using System.Collections.Concurrent;
using System.Security.Cryptography;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using SomosCotorra.Api.Auth;
using SomosCotorra.Api.Auth.Idp;

namespace SomosCotorra.Api.Tests.Support;

/// <summary>
/// Entorno de las pruebas de <c>idp-migrate</c> e <c>idp-admin</c>: una API real (para su base de datos migrada y para comprobar
/// sesiones) y los subcomandos ejecutados en proceso contra esa misma base, con el doble de la Admin API de Keycloak.
/// </summary>
public sealed class CommandEnv : IAsyncDisposable
{
    public ApiFactory Factory { get; } = new();
    public FakeIdpAdmin Idp => Factory.IdpAdmin;

    /// <summary>Todo lo que registran los subcomandos (mensaje y excepción).</summary>
    public ConcurrentQueue<string> Logs { get; } = new();

    public string ClientSecret { get; private set; } = Convert.ToHexString(RandomNumberGenerator.GetBytes(16));

    /// <summary>Si se indica, los subcomandos hablan con este Keycloak real (con su cliente de producción) en vez de con el doble.</summary>
    public SharedKeycloak? Real { get; private set; }

    public static async Task<CommandEnv> CreateAsync(SharedKeycloak real)
    {
        var env = await CreateAsync();
        env.Real = real;
        env.ClientSecret = real.AdminSecret;
        env.IdpSettings["IdpAdmin:BaseUrl"] = real.BaseUrl;
        env.IdpSettings["IdpAdmin:ClientId"] = SharedKeycloak.AdminClientId;
        env.IdpSettings["IdpAdmin:RequestTimeoutSeconds"] = "20";
        return env;
    }

    /// <summary>Ajustes de la Admin API que se pueden vaciar para probar la configuración incompleta.</summary>
    public Dictionary<string, string?> IdpSettings { get; } = new()
    {
        ["IdpAdmin:BaseUrl"] = "http://keycloak.test/idp",
        ["IdpAdmin:Realm"] = "cotorra",
        ["IdpAdmin:ClientId"] = "cotorra-admin",
    };

    /// <summary>Entrada estándar simulada de los subcomandos (<c>null</c> = ninguna) y si la terminal es interactiva.</summary>
    public string? Stdin { get; set; }

    public bool Interactive { get; set; }

    public static async Task<CommandEnv> CreateAsync()
    {
        var env = new CommandEnv();
        await env.Factory.InitializeAsync();
        await env.Factory.WithDbAsync(db => db.Database.CanConnectAsync()); // arranca el host y migra la base
        return env;
    }

    /// <summary>Ejecuta <c>idp-migrate</c> o <c>idp-admin</c> (primer argumento) y devuelve el código de salida y lo escrito.</summary>
    public Task<(int Code, string Output)> RunAsync(string mode, params string[] args) => RunAsync(mode, null, args);

    public async Task<(int Code, string Output)> RunAsync(string mode, Action<HostApplicationBuilder>? extra, params string[] args)
    {
        var output = new StringWriter();
        var code = await IdpCommandHost.RunAsync(args, output, b =>
        {
            b.Configuration.AddInMemoryCollection(new Dictionary<string, string?>
            {
                ["ConnectionStrings:Default"] = Factory.Settings["ConnectionStrings:Default"],
                ["Auth:Mode"] = mode,
                ["IdpAdmin:ClientSecret"] = ClientSecret,
            });
            b.Configuration.AddInMemoryCollection(IdpSettings);
            b.Logging.AddProvider(new CaptureLoggerProvider(Logs));
            extra?.Invoke(b);
            if (Real is null)
            {
                b.Services.RemoveAll<IIdpAdminClient>();
                b.Services.AddSingleton<IIdpAdminClient>(Idp);
            }
        }, input: new StringReader(Stdin ?? ""), interactive: Interactive);
        return (code, output.ToString());
    }

    public static string NewEmail() => $"{Guid.NewGuid():N}@example.com";

    /// <summary>Usuario local con la contraseña hasheada por Identity (SHA-512) o, si se da <paramref name="rawHash"/>, con ese hash.</summary>
    public async Task<User> AddUserAsync(string? email = null, string? rawHash = null, bool noHash = false, bool deleted = false, string displayName = "Usuario")
    {
        email ??= NewEmail();
        var user = new User { Id = Guid.NewGuid(), UserName = email, Email = email, DisplayName = displayName, CreatedAt = DateTimeOffset.UtcNow };
        using (var scope = Factory.Services.CreateScope())
        {
            var users = scope.ServiceProvider.GetRequiredService<UserManager<User>>();
            var result = noHash ? await users.CreateAsync(user) : await users.CreateAsync(user, ApiFactory.TestPass);
            await Assert.That(result.Succeeded).IsTrue();
        }
        if (rawHash is not null)
            await Factory.WithDbAsync(db => db.Users.Where(u => u.Id == user.Id).ExecuteUpdateAsync(s => s.SetProperty(u => u.PasswordHash, rawHash)));
        if (deleted)
            await Factory.WithDbAsync(db => db.Users.Where(u => u.Id == user.Id).ExecuteUpdateAsync(s => s.SetProperty(u => u.DeletedAt, DateTimeOffset.UtcNow)));
        return user;
    }

    public Task LinkAsync(Guid userId, string sub) =>
        Factory.WithDbAsync(async db =>
        {
            db.UserLogins.Add(new IdentityUserLogin<Guid> { LoginProvider = "keycloak", ProviderKey = sub, ProviderDisplayName = "keycloak", UserId = userId });
            await db.SaveChangesAsync();
        });

    public Task<List<string>> LinksOfAsync(Guid userId) =>
        Factory.WithDbAsync(db => db.UserLogins.AsNoTracking().Where(l => l.UserId == userId).Select(l => l.ProviderKey).ToListAsync());

    public Task<int> LinkCountAsync() => Factory.WithDbAsync(db => db.UserLogins.CountAsync());

    public Task<string?> StampOfAsync(Guid userId) =>
        Factory.WithDbAsync(db => db.Users.Where(u => u.Id == userId).Select(u => u.SecurityStamp).SingleAsync());

    public ValueTask DisposeAsync() => Factory.DisposeAsync();
}
