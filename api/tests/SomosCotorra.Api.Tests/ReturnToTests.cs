using SomosCotorra.Api.Auth.Oidc;

namespace SomosCotorra.Api.Tests;

/// <summary>Destino de la redirección tras entrar (RF-07): solo rutas relativas del propio sitio. No necesita Docker.</summary>
public class ReturnToTests
{
    [Test]
    [Arguments("/", "/")]
    [Arguments("/servers", "/servers")]
    [Arguments("/servers/abc?tab=1&x=2#fin", "/servers/abc?tab=1&x=2#fin")]
    [Arguments("/a%20b", "/a%20b")]
    public async Task Las_rutas_relativas_se_respetan(string raw, string expected) =>
        await Assert.That(ReturnTo.Normalize(raw)).IsEqualTo(expected);

    [Test]
    [Arguments(null)]
    [Arguments("")]
    [Arguments("servers")]
    [Arguments("//example.com")]
    [Arguments("///example.com")]
    [Arguments("/\\example.com")]
    [Arguments("\\\\example.com")]
    [Arguments("https://example.com")]
    [Arguments("javascript:alert(1)")]
    [Arguments("/a\r\nSet-Cookie: x=1")]
    [Arguments("/a\tb")]
    [Arguments("/a\\b")]
    public async Task Lo_que_no_es_una_ruta_relativa_segura_vuelve_a_la_raiz(string? raw) =>
        await Assert.That(ReturnTo.Normalize(raw)).IsEqualTo("/");

    [Test]
    public async Task El_limite_es_de_512_caracteres()
    {
        await Assert.That(ReturnTo.Normalize("/" + new string('a', 511)).Length).IsEqualTo(512);
        await Assert.That(ReturnTo.Normalize("/" + new string('a', 512))).IsEqualTo("/");
    }

    [Test]
    [Arguments("/settings", "password", "changed", "/settings?password=changed")]
    [Arguments("/settings?tab=1", "password", "error", "/settings?tab=1&password=error")]
    [Arguments("/settings#seccion", "password", "error", "/settings?password=error#seccion")]
    [Arguments("/", "a b", "c&d", "/?a%20b=c%26d")]
    public async Task WithQuery_anade_el_parametro_escapado_y_conserva_el_fragmento(string to, string key, string value, string expected) =>
        await Assert.That(ReturnTo.WithQuery(to, key, value)).IsEqualTo(expected);
}
