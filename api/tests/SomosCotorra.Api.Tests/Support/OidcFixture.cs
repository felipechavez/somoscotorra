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

    public async Task InitializeAsync()
    {
        Idp = await FakeOidcProvider.StartAsync();
        Factory = new ApiFactory();
        Factory.ConfigureTestServices = services =>
            services.AddSingleton<Microsoft.EntityFrameworkCore.Diagnostics.IInterceptor>(Fault);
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
