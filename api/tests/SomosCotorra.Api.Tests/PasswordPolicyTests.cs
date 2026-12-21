using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.Identity;
using Microsoft.Extensions.DependencyInjection;
using SomosCotorra.Api.Auth;
using SomosCotorra.Api.Tests.Support;

namespace SomosCotorra.Api.Tests;

/// <summary>Política de contraseñas nuevas: mínimo 10, mayúscula, minúscula, número y símbolo.</summary>
[ClassDataSource<ApiFactory>(Shared = SharedType.PerClass)]
[NotInParallel(nameof(PasswordPolicyTests))]
[ParallelGroup(Tandas.T3)]
public class PasswordPolicyTests(ApiFactory factory)
{
    private const string Policy =
        "La contraseña no cumple los requisitos (mínimo 10 caracteres, con mayúscula, minúscula, número y símbolo).";

    /// <summary>Contraseña anterior a la política: solo minúsculas y guiones.</summary>
    private const string Legacy = "correct-horse-battery";

    private static string NewEmail() => $"{Guid.NewGuid():N}@example.com";

    private async Task<HttpResponseMessage> RegisterAsync(string email, string value, string inviteCode) =>
        await factory.CreateAnonymous()
            .PostAsJsonAsync("/api/auth/register", new { email, displayName = "Ana", password = value, inviteCode });

    private async Task<HttpStatusCode> LoginStatusAsync(string email, string value) =>
        (await factory.CreateAnonymous().PostAsJsonAsync("/api/auth/login", new { email, password = value })).StatusCode;

    private static async Task AssertPolicyErrorAsync(HttpResponseMessage response, string key)
    {
        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.BadRequest);
        using var doc = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        var errors = doc.RootElement.GetProperty("errors").EnumerateObject().ToList();
        await Assert.That(errors.Count).IsEqualTo(1);
        await Assert.That(errors[0].Name).IsEqualTo(key);
        await Assert.That(errors[0].Value[0].GetString()).IsEqualTo(Policy);
    }

    /// <summary>Usuario guardado sin pasar por los validadores, como los creados antes de la política.</summary>
    private async Task<string> CreateLegacyUserAsync()
    {
        var email = NewEmail();
        using var scope = factory.Services.CreateScope();
        var users = scope.ServiceProvider.GetRequiredService<UserManager<User>>();
        var user = new User { Id = Guid.NewGuid(), UserName = email, Email = email, DisplayName = "Antigua", CreatedAt = DateTimeOffset.UtcNow };
        user.PasswordHash = users.PasswordHasher.HashPassword(user, Legacy);
        await Assert.That((await users.CreateAsync(user)).Succeeded).IsTrue();
        return email;
    }

    public sealed record Vector(string Case, string Value, bool Valid);

    /// <summary>Tabla compartida con la web y con el realm de Keycloak (`passwordPolicy.vectors.json`).</summary>
    public static IEnumerable<Func<Vector>> Vectors() =>
        JsonSerializer.Deserialize<Vector[]>(
                File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "passwordPolicy.vectors.json")),
                JsonSerializerOptions.Web)!
            .Select(vector => (Func<Vector>)(() => vector));

    [Test]
    [MethodDataSource(nameof(Vectors))]
    public async Task La_tabla_compartida_con_la_web_da_el_mismo_resultado_al_registrarse(Vector vector)
    {
        var w = await World.CreateAsync(factory);
        var invite = await w.CreateInviteAsync();

        var response = await RegisterAsync(NewEmail(), vector.Value, invite.Code);

        await Assert.That(response.StatusCode)
            .IsEqualTo(vector.Valid ? HttpStatusCode.Created : HttpStatusCode.BadRequest)
            .Because(vector.Case);
    }

    [Test]
    [Arguments("Abcdef-1x")] // 9 caracteres
    [Arguments("abcdefg-1x")] // sin mayúscula
    [Arguments("ABCDEFG-1X")] // sin minúscula
    [Arguments("Abcdefg-xx")] // sin número
    [Arguments("Abcdefg12x")] // sin símbolo
    [Arguments("Ábcdefg-1x")] // una letra con tilde no cuenta como mayúscula
    public async Task Cada_regla_incumplida_es_400_en_registro_y_en_cambio(string weak)
    {
        var w = await World.CreateAsync(factory);
        var invite = await w.CreateInviteAsync();

        await AssertPolicyErrorAsync(await RegisterAsync(NewEmail(), weak, invite.Code), "password");

        var changed = await w.Member.Post("/api/auth/password", new { currentPassword = ApiFactory.TestPass, newPassword = weak });
        await AssertPolicyErrorAsync(changed, "newPassword");
        await Assert.That(await LoginStatusAsync(w.Member.Email, ApiFactory.TestPass)).IsEqualTo(HttpStatusCode.OK);
        await Assert.That(await LoginStatusAsync(w.Member.Email, weak)).IsEqualTo(HttpStatusCode.Unauthorized);
    }

    [Test]
    [Arguments("Abcdefg-1x")] // exactamente 10
    [Arguments("Abcdefg 1x")] // el espacio es un símbolo
    [Arguments("Abcdefgñ1x")] // la ñ también
    [Arguments("Abcdefgá1x")] // y una vocal con tilde
    public async Task Una_contrasena_que_cumple_en_el_limite_se_acepta_en_registro_y_en_cambio(string strong)
    {
        var w = await World.CreateAsync(factory);
        var invite = await w.CreateInviteAsync();
        var email = NewEmail();

        await Assert.That((await RegisterAsync(email, strong, invite.Code)).StatusCode).IsEqualTo(HttpStatusCode.Created);
        await Assert.That(await LoginStatusAsync(email, strong)).IsEqualTo(HttpStatusCode.OK);

        var changed = await w.Member.Post("/api/auth/password", new { currentPassword = ApiFactory.TestPass, newPassword = strong });
        await Assert.That(changed.StatusCode).IsEqualTo(HttpStatusCode.OK);
        await Assert.That(await LoginStatusAsync(w.Member.Email, strong)).IsEqualTo(HttpStatusCode.OK);
    }

    [Test]
    public async Task Contrasena_debil_con_correo_registrado_o_nuevo_responde_igual()
    {
        var w = await World.CreateAsync(factory);
        var invite = await w.CreateInviteAsync(new { maxUses = 1 });

        await AssertPolicyErrorAsync(await RegisterAsync(w.Member.Email, Legacy, invite.Code), "password");
        await AssertPolicyErrorAsync(await RegisterAsync(NewEmail(), Legacy, invite.Code), "password");
        // Los intentos fallidos no gastan el único uso de la invitación.
        await Assert.That((await RegisterAsync(NewEmail(), ApiFactory.TestPass, invite.Code)).StatusCode).IsEqualTo(HttpStatusCode.Created);
    }

    [Test]
    public async Task Un_cambio_rechazado_no_corta_otras_sesiones_y_los_logs_no_llevan_la_contrasena()
    {
        var w = await World.CreateAsync(factory);
        var invite = await w.CreateInviteAsync();
        var other = await factory.LoginAsync(w.Member.Email, ApiFactory.TestPass);
        var weak = "sin-mayusculas-" + Guid.NewGuid().ToString("N");

        await AssertPolicyErrorAsync(await RegisterAsync(NewEmail(), weak, invite.Code), "password");
        var changed = await w.Member.Post("/api/auth/password", new { currentPassword = ApiFactory.TestPass, newPassword = weak });
        await AssertPolicyErrorAsync(changed, "newPassword");

        // El SecurityStamp no rota: los dos access token siguen valiendo y la otra sesión puede refrescar.
        await Assert.That((await w.Member.Get("/api/me")).StatusCode).IsEqualTo(HttpStatusCode.OK);
        await Assert.That((await other.Get("/api/me")).StatusCode).IsEqualTo(HttpStatusCode.OK);
        await Assert.That((await Session.RefreshWith(factory.CreateAnonymous(), other.RefreshCookie)).StatusCode).IsEqualTo(HttpStatusCode.OK);
        await Assert.That(string.Join('\n', factory.Logs)).DoesNotContain(weak);
    }

    [Test]
    public async Task Una_cuenta_anterior_sin_composicion_inicia_sesion_y_puede_cambiar_a_una_que_cumpla()
    {
        var email = await CreateLegacyUserAsync();
        var session = await factory.LoginAsync(email, Legacy);

        await Assert.That((await Session.RefreshWith(factory.CreateAnonymous(), session.RefreshCookie)).StatusCode).IsEqualTo(HttpStatusCode.OK);
        var changed = await session.Post("/api/auth/password", new { currentPassword = Legacy, newPassword = ApiFactory.TestPass });

        await Assert.That(changed.StatusCode).IsEqualTo(HttpStatusCode.OK);
        await Assert.That(await LoginStatusAsync(email, ApiFactory.TestPass)).IsEqualTo(HttpStatusCode.OK);
    }

    [Test]
    public async Task Una_cuenta_anterior_sin_composicion_puede_cambiar_el_correo_y_borrarse()
    {
        var session = await factory.LoginAsync(await CreateLegacyUserAsync(), Legacy);

        var renamed = await session.Put("/api/me/email", new { email = NewEmail(), currentPassword = Legacy });
        await Assert.That(renamed.StatusCode).IsEqualTo(HttpStatusCode.OK);

        var deleted = await session.Post("/api/auth/delete-account", new { password = Legacy, confirmation = "ELIMINAR" });
        await Assert.That(deleted.StatusCode).IsEqualTo(HttpStatusCode.NoContent);
    }
}
