using Microsoft.Extensions.DependencyInjection;
using TUnit.Core.Interfaces;

namespace SomosCotorra.Api.Tests.Support;

/// <summary>API en modo <c>oidc</c> con el doble de Keycloak y un servidor con propietaria (hay usuarios: el alta exige invitación).</summary>
public sealed class OidcFixture : IAsyncInitializer, IAsyncDisposable
{
    public FakeOidcProvider Idp { get; private set; } = null!;
    public ApiFactory Factory { get; private set; } = null!;
    public OidcFlow Flow { get; private set; } = null!;
    public World World { get; private set; } = null!;

    /// <summary>Fallo a demanda del guardado de usuarios (rotación del stamp).</summary>
    public UserUpdateFault Fault { get; } = new();

    /// <summary>Fallo a demanda del guardado del vínculo con Keycloak (alta cerrada: el usuario de Keycloak ya existe).</summary>
    public LinkFault Links { get; } = new();

    /// <summary>Hace coincidir las lecturas de la tabla de bajas pendientes de dos procesos (prueba de la reclamación de filas).</summary>
    public ArrivalBarrierInterceptor DeletionReads { get; } = new(sql => sql.Contains("\"IdpUserDeletions\"") && sql.TrimStart().StartsWith("SELECT", StringComparison.OrdinalIgnoreCase));

    public async Task InitializeAsync()
    {
        Idp = await FakeOidcProvider.StartAsync();
        Factory = new ApiFactory();
        Factory.ConfigureTestServices = services =>
        {
            services.AddSingleton<Microsoft.EntityFrameworkCore.Diagnostics.IInterceptor>(Fault);
            services.AddSingleton<Microsoft.EntityFrameworkCore.Diagnostics.IInterceptor>(Links);
            services.AddSingleton<Microsoft.EntityFrameworkCore.Diagnostics.IInterceptor>(DeletionReads);
        };
        Idp.Configure(Factory, "oidc");
        await Factory.InitializeAsync();
        Flow = new OidcFlow(Factory, Idp);
        World = await World.CreateAsync(Factory);
    }

    public async ValueTask DisposeAsync()
    {
        await Factory.DisposeAsync();
        await Idp.DisposeAsync();
    }
}
