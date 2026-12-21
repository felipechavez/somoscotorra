using System.Security.Claims;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.Extensions.Options;
using SomosCotorra.Api.Auth;
using SomosCotorra.Api.Common;
using SomosCotorra.Api.Tests.Support;

namespace SomosCotorra.Api.Tests;

/// <summary>Reautenticación reciente (RF-12): la regla del claim <c>rat</c>, sin base de datos.</summary>
public class RecentAuthTests
{
    private static readonly DateTimeOffset Now = new(2026, 6, 1, 12, 0, 0, TimeSpan.Zero);
    private static readonly AuthOptions Options = new() { ReauthMinutes = 5 };

    private static ClaimsPrincipal With(string? rat) =>
        new(new ClaimsIdentity(rat is null ? [] : [new Claim(RecentAuth.Claim, rat)], "test"));

    private static bool Recent(string? rat) => RecentAuth.IsRecent(With(rat), Options, new FixedTime(Now));

    // ---- 1. Camino exitoso ----

    [Test]
    public async Task Una_reautenticacion_de_hace_un_minuto_es_reciente()
    {
        await Assert.That(Recent(Now.AddMinutes(-1).ToUnixTimeSeconds().ToString())).IsTrue();
        await Assert.That(RecentAuth.Require(With(Now.AddMinutes(-1).ToUnixTimeSeconds().ToString()), Microsoft.Extensions.Options.Options.Create(Options), new FixedTime(Now))).IsNull();
    }

    // ---- 3. Casos límite ----

    [Test]
    public async Task El_limite_son_exactamente_los_minutos_configurados()
    {
        await Assert.That(Recent(Now.AddMinutes(-5).AddSeconds(1).ToUnixTimeSeconds().ToString())).IsTrue();
        await Assert.That(Recent(Now.AddMinutes(-5).ToUnixTimeSeconds().ToString())).IsFalse();
        await Assert.That(Recent(Now.AddMinutes(-6).ToUnixTimeSeconds().ToString())).IsFalse();
    }

    [Test]
    public async Task Respeta_un_valor_distinto_de_ReauthMinutes()
    {
        var strict = new AuthOptions { ReauthMinutes = 1 };
        var principal = With(Now.AddMinutes(-2).ToUnixTimeSeconds().ToString());
        await Assert.That(RecentAuth.IsRecent(principal, strict, new FixedTime(Now))).IsFalse();
        await Assert.That(RecentAuth.IsRecent(principal, Options, new FixedTime(Now))).IsTrue();
    }

    // ---- 5. Negativos ----

    [Test]
    [Arguments(null)]
    [Arguments("")]
    [Arguments("abc")]
    [Arguments("-5")]
    [Arguments("0")]
    [Arguments("1.5")]
    [Arguments("99999999999999999999")]
    [Arguments("999999999999")]
    public async Task Sin_claim_o_con_un_valor_no_numerico_o_imposible_no_es_reciente(string? rat)
    {
        await Assert.That(Recent(rat)).IsFalse();
    }

    [Test]
    public async Task Un_instante_futuro_no_es_una_reautenticacion()
    {
        await Assert.That(Recent(Now.AddMinutes(10).ToUnixTimeSeconds().ToString())).IsFalse();
        // Un desfase pequeño de reloj sí se tolera.
        await Assert.That(Recent(Now.AddSeconds(10).ToUnixTimeSeconds().ToString())).IsTrue();
    }

    // ---- 4. Errores: la respuesta es 403 con reauth y nunca 401 ----

    [Test]
    public async Task Sin_reautenticacion_reciente_la_respuesta_es_403_con_reauth_true()
    {
        var result = RecentAuth.Require(With(null), Microsoft.Extensions.Options.Options.Create(Options), new FixedTime(Now));

        var problem = await Assert.That(result).IsTypeOf<ProblemHttpResult>();
        await Assert.That(problem!.StatusCode).IsEqualTo(StatusCodes.Status403Forbidden);
        await Assert.That((bool)problem.ProblemDetails.Extensions["reauth"]!).IsTrue();
    }
}
