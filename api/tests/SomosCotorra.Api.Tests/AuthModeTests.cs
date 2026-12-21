using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.Authentication;
using Microsoft.Extensions.DependencyInjection;
using SomosCotorra.Api.Auth.Oidc;
using SomosCotorra.Api.Tests.Support;

namespace SomosCotorra.Api.Tests;

/// <summary>Modos de autenticación (RF-06): <c>local</c> por defecto, <c>dual</c> y <c>oidc</c>, y su validación al arrancar.</summary>
[NotInParallel(nameof(AuthModeTests))]
[ParallelGroup(Tandas.T2)]
public class AuthModeTests
{
    private static string NewEmail() => $"{Guid.NewGuid():N}@example.com";

    private static async Task<(ApiFactory Factory, FakeOidcProvider? Idp)> CreateAsync(
        string? mode, Action<Dictionary<string, string?>>? configure = null)
    {
        var factory = new ApiFactory();
        FakeOidcProvider? idp = null;
        if (mode is not null && mode != "local")
        {
            idp = await FakeOidcProvider.StartAsync();
            idp.Configure(factory, mode);
        }
        else if (mode == "local")
        {
            factory.Settings["Auth:Mode"] = "local";
        }
        configure?.Invoke(factory.Settings);
        await factory.InitializeAsync();
        return (factory, idp);
    }

    private static async Task<string> OptionsModeAsync(HttpClient http)
    {
        var response = await http.GetAsync("/api/auth/options");
        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.OK);
        using var doc = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        return doc.RootElement.GetProperty("mode").GetString()!;
    }

    private static async Task AssertProblem404Async(HttpResponseMessage response)
    {
        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.NotFound);
        await Assert.That(response.Content.Headers.ContentType?.MediaType).IsEqualTo("application/problem+json");
    }

    /// <summary>Mensajes de la excepción y de todas sus causas: el arranque fallido llega envuelto.</summary>
    private static string Flatten(Exception ex) => string.Join(" | ", Chain(ex).Select(e => e.Message));

    private static IEnumerable<Exception> Chain(Exception? ex)
    {
        for (; ex is not null; ex = ex.InnerException)
        {
            yield return ex;
            if (ex is AggregateException agg)
                foreach (var inner in agg.InnerExceptions.SelectMany(Chain)) yield return inner;
        }
    }

    private static async Task<string?> StartupErrorAsync(Action<Dictionary<string, string?>> configure, string mode)
    {
        var (factory, idp) = await CreateAsync(mode: null, configure);
        await using (factory)
        await using (idp)
        {
            try
            {
                factory.CreateAnonymous();
                return null;
            }
            catch (Exception ex)
            {
                return Flatten(ex);
            }
        }
    }

    // ---- 1. Camino exitoso ----

    [Test]
    public async Task Sin_configurar_el_modo_es_local_y_las_rutas_de_oidc_no_existen()
    {
        var (factory, _) = await CreateAsync(mode: null);
        await using var _f = factory;
        var http = factory.CreateAnonymous();

        await Assert.That(await OptionsModeAsync(http)).IsEqualTo("local");
        await AssertProblem404Async(await http.GetAsync("/api/auth/oidc/start"));
        await AssertProblem404Async(await http.GetAsync("/api/auth/oidc/callback"));

        // El esquema OIDC no está registrado en local.
        var schemes = factory.Services.GetRequiredService<IAuthenticationSchemeProvider>();
        await Assert.That(await schemes.GetSchemeAsync(OidcEndpoints.Scheme)).IsNull();

        // La contraseña propia funciona como siempre: registro (primer usuario), login y cambio de contraseña.
        var email = NewEmail();
        var register = await http.PostAsJsonAsync("/api/auth/register",
            new { email, displayName = "Primera", password = ApiFactory.TestPass });
        await Assert.That(register.StatusCode).IsEqualTo(HttpStatusCode.Created);
        var session = await factory.LoginAsync(email, ApiFactory.TestPass);
        var changed = await session.Post("/api/auth/password", new { currentPassword = ApiFactory.TestPass, newPassword = ApiFactory.OtherPass });
        await Assert.That(changed.StatusCode).IsEqualTo(HttpStatusCode.OK);
    }

    [Test]
    public async Task Modo_dual_admite_contrasena_y_oidc()
    {
        var (factory, idp) = await CreateAsync("dual");
        await using var _f = factory;
        await using var _i = idp;
        var http = factory.CreateAnonymous();

        await Assert.That(await OptionsModeAsync(http)).IsEqualTo("dual");
        var schemes = factory.Services.GetRequiredService<IAuthenticationSchemeProvider>();
        await Assert.That(await schemes.GetSchemeAsync(OidcEndpoints.Scheme)).IsNotNull();

        var email = NewEmail();
        var register = await http.PostAsJsonAsync("/api/auth/register",
            new { email, displayName = "Dual", password = ApiFactory.TestPass });
        await Assert.That(register.StatusCode).IsEqualTo(HttpStatusCode.Created);
        var session = await factory.LoginAsync(email, ApiFactory.TestPass);
        var changed = await session.Post("/api/auth/password", new { currentPassword = ApiFactory.TestPass, newPassword = ApiFactory.OtherPass });
        await Assert.That(changed.StatusCode).IsEqualTo(HttpStatusCode.OK);

        var flow = new OidcFlow(factory, idp!);
        var started = await flow.StartAsync(flow.CreateClient());
        await Assert.That(started.Response.StatusCode).IsEqualTo(HttpStatusCode.Redirect);
    }

    [Test]
    public async Task Modo_oidc_quita_la_contrasena_propia_y_conserva_el_resto()
    {
        var (factory, idp) = await CreateAsync("oidc");
        await using var _f = factory;
        await using var _i = idp;
        var http = factory.CreateAnonymous();
        await Assert.That(await OptionsModeAsync(http)).IsEqualTo("oidc");

        await AssertProblem404Async(await http.PostAsJsonAsync("/api/auth/register",
            new { email = NewEmail(), displayName = "X", password = ApiFactory.TestPass }));
        await AssertProblem404Async(await http.PostAsJsonAsync("/api/auth/login",
            new { email = NewEmail(), password = ApiFactory.TestPass }));

        var session = await factory.CreateUserAsync();
        await AssertProblem404Async(await session.Post("/api/auth/password",
            new { currentPassword = ApiFactory.TestPass, newPassword = ApiFactory.OtherPass }));

        // Refresh, /me y cierres de sesión siguen funcionando.
        var refresh = await Session.RefreshWith(factory.CreateAnonymous(), session.RefreshCookie);
        await Assert.That(refresh.StatusCode).IsEqualTo(HttpStatusCode.OK);
        await Assert.That((await session.Get("/api/me")).StatusCode).IsEqualTo(HttpStatusCode.OK);
        await Assert.That((await session.Post("/api/auth/logout-all")).StatusCode).IsEqualTo(HttpStatusCode.NoContent);
        await Assert.That((await http.PostAsync("/api/auth/logout", null)).StatusCode).IsEqualTo(HttpStatusCode.NoContent);
    }

    [Test]
    public async Task El_modo_no_distingue_mayusculas()
    {
        var (factory, idp) = await CreateAsync("Oidc");
        await using var _f = factory;
        await using var _i = idp;
        await Assert.That(await OptionsModeAsync(factory.CreateAnonymous())).IsEqualTo("oidc");
    }

    // ---- 2. Validaciones ----

    [Test]
    [Arguments("otro")]
    [Arguments("3")]
    [Arguments("locall")]
    public async Task Un_modo_desconocido_impide_arrancar_y_nombra_la_opcion(string mode)
    {
        var error = await StartupErrorAsync(s => s["Auth:Mode"] = mode, mode);
        await Assert.That(error).IsNotNull();
        await Assert.That(error!).Contains("Auth:Mode");
    }

    [Test]
    public async Task Fuera_de_local_la_configuracion_de_oidc_e_idpadmin_es_obligatoria()
    {
        var oidc = await StartupErrorAsync(s => { s["Auth:Mode"] = "oidc"; s["IdpAdmin:BaseUrl"] = "http://keycloak:8080/idp"; }, "oidc");
        await Assert.That(oidc).IsNotNull();
        await Assert.That(oidc!).Contains("Oidc:");

        var admin = await StartupErrorAsync(s =>
        {
            s["Auth:Mode"] = "dual";
            s["Oidc:Authority"] = "http://localhost/idp/realms/cotorra";
            s["Oidc:MetadataAddress"] = "http://keycloak:8080/idp/realms/cotorra/.well-known/openid-configuration";
            s["Oidc:RedirectUri"] = "http://localhost/api/auth/oidc/callback";
            s["Oidc:ClientId"] = "cotorra-api";
            s["Oidc:ClientSecret"] = "x";
        }, "dual");
        await Assert.That(admin).IsNotNull();
        await Assert.That(admin!).Contains("IdpAdmin:");
    }

    // ---- 3. Casos límite ----

    [Test]
    public async Task En_local_la_configuracion_de_oidc_no_se_valida()
    {
        var (factory, _) = await CreateAsync("local", s =>
        {
            s["Oidc:Authority"] = "esto-no-es-una-url";
            s["Oidc:ClientId"] = "";
            s["IdpAdmin:BaseUrl"] = "tampoco";
        });
        await using var _f = factory;
        await Assert.That(await OptionsModeAsync(factory.CreateAnonymous())).IsEqualTo("local");
    }

    [Test]
    public async Task Un_refresh_emitido_en_local_sigue_valiendo_tras_pasar_a_oidc()
    {
        var (local, _) = await CreateAsync("local");
        await using var _l = local;
        var session = await local.CreateUserAsync();

        // Mismo PostgreSQL y misma clave de firma, otro modo y un reinicio.
        var idp = await FakeOidcProvider.StartAsync();
        await using var _i = idp;
        var oidc = new ApiFactory();
        idp.Configure(oidc, "oidc");
        oidc.Settings["Jwt:SigningKey"] = local.Settings["Jwt:SigningKey"];
        await oidc.InitializeAsync();
        oidc.Settings["ConnectionStrings:Default"] = local.Settings["ConnectionStrings:Default"];
        await using var _o = oidc;

        var http = oidc.CreateAnonymous();
        var refresh = await Session.RefreshWith(http, session.RefreshCookie);
        await Assert.That(refresh.StatusCode).IsEqualTo(HttpStatusCode.OK);
        var renewed = await Session.FromAuthAsync(http, refresh);
        await Assert.That(renewed.UserId).IsEqualTo(session.UserId);
        await Assert.That((await renewed.Get("/api/me")).StatusCode).IsEqualTo(HttpStatusCode.OK);
    }

    // ---- 4. Errores ----

    [Test]
    public async Task Un_cuerpo_valido_en_una_ruta_de_contrasena_da_404_con_problemdetails_en_oidc()
    {
        var (factory, idp) = await CreateAsync("oidc");
        await using var _f = factory;
        await using var _i = idp;
        var response = await factory.CreateAnonymous().PostAsJsonAsync("/api/auth/login", new { email = NewEmail(), password = "x" });
        await AssertProblem404Async(response);
        var body = await response.Content.ReadAsStringAsync();
        await Assert.That(body).Contains("\"status\":404");
    }

    // ---- 5. Negativos ----

    [Test]
    public async Task En_local_dual_y_oidc_los_endpoints_de_otro_modo_no_son_accesibles()
    {
        // local: no hay OIDC.
        var (local, _) = await CreateAsync("local");
        await using var _l = local;
        await AssertProblem404Async(await local.CreateAnonymous().GetAsync("/api/auth/oidc/start?returnTo=/"));

        // oidc: no hay contraseña ni siquiera con un usuario existente.
        var (oidc, idp) = await CreateAsync("oidc");
        await using var _o = oidc;
        await using var _i = idp;
        var user = await oidc.CreateUserAsync();
        await AssertProblem404Async(await oidc.CreateAnonymous().PostAsJsonAsync("/api/auth/login",
            new { email = user.Email, password = ApiFactory.TestPass }));
    }

    // ---- 6. Interacciones: política «auth» en start ----

    [Test]
    public async Task Start_usa_la_politica_auth_y_la_tercera_peticion_da_429()
    {
        var (factory, idp) = await CreateAsync("dual", s =>
        {
            s["RateLimiting:Enabled"] = "true";
            s["RateLimiting:AuthPermitLimit"] = "2";
        });
        await using var _f = factory;
        await using var _i = idp;
        var flow = new OidcFlow(factory, idp!);
        var http = flow.CreateClient();
        await Assert.That((await http.GetAsync("/api/auth/oidc/start")).StatusCode).IsEqualTo(HttpStatusCode.Redirect);
        await Assert.That((await http.GetAsync("/api/auth/oidc/start")).StatusCode).IsEqualTo(HttpStatusCode.Redirect);
        await Assert.That((await http.GetAsync("/api/auth/oidc/start")).StatusCode).IsEqualTo((HttpStatusCode)429);
    }

    [Test]
    public async Task Options_no_gasta_la_cuota_de_auth_de_start()
    {
        var (factory, idp) = await CreateAsync("dual", s =>
        {
            s["RateLimiting:Enabled"] = "true";
            s["RateLimiting:AuthPermitLimit"] = "2";
        });
        await using var _f = factory;
        await using var _i = idp;
        var flow = new OidcFlow(factory, idp!);
        var http = flow.CreateClient();
        for (var i = 0; i < 6; i++)
            await Assert.That((await http.GetAsync("/api/auth/options")).StatusCode).IsEqualTo(HttpStatusCode.OK);
        await Assert.That((await http.GetAsync("/api/auth/oidc/start")).StatusCode).IsEqualTo(HttpStatusCode.Redirect);
        await Assert.That((await http.GetAsync("/api/auth/oidc/start")).StatusCode).IsEqualTo(HttpStatusCode.Redirect);
        await Assert.That((await http.GetAsync("/api/auth/oidc/start")).StatusCode).IsEqualTo((HttpStatusCode)429);
    }
}
