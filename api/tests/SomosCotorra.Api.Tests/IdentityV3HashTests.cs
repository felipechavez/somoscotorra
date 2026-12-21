using System.Buffers.Binary;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Identity;
using SomosCotorra.Api.Auth;
using SomosCotorra.Api.Auth.Idp;

namespace SomosCotorra.Api.Tests;

/// <summary>Análisis del hash de Identity v3 y su traducción a una credencial de Keycloak (RF-16, T-29). No necesita Docker.</summary>
public class IdentityV3HashTests
{
    // Contraseña de prueba generada en cada ejecución: no es un secreto real.
    private static readonly string Password = "Aa1!" + Convert.ToHexString(RandomNumberGenerator.GetBytes(8));

    /// <summary>Construye un hash v3 con el PRF dado, sin pasar por Identity (para SHA-1, SHA-256 y casos defectuosos).</summary>
    private static byte[] Build(uint prf, uint iterations, byte[] salt, byte[] subkey, uint? declaredSaltLength = null)
    {
        var data = new byte[13 + salt.Length + subkey.Length];
        data[0] = 0x01;
        BinaryPrimitives.WriteUInt32BigEndian(data.AsSpan(1), prf);
        BinaryPrimitives.WriteUInt32BigEndian(data.AsSpan(5), iterations);
        BinaryPrimitives.WriteUInt32BigEndian(data.AsSpan(9), declaredSaltLength ?? (uint)salt.Length);
        salt.CopyTo(data, 13);
        subkey.CopyTo(data, 13 + salt.Length);
        return data;
    }

    private static string B64(byte[] data) => Convert.ToBase64String(data);
    private static byte[] Random(int length) => RandomNumberGenerator.GetBytes(length);

    private static IdentityV3Hash Parse(string hash)
    {
        var ok = IdentityV3Hash.TryParse(hash, out var parsed, out var reason);
        if (!ok) throw new InvalidOperationException($"No se esperaba un fallo: {reason}");
        return parsed!;
    }

    private static string ReasonOf(string? hash)
    {
        IdentityV3Hash.TryParse(hash, out var parsed, out var reason);
        if (parsed is not null) throw new InvalidOperationException("Se esperaba un fallo.");
        return reason;
    }

    // ---- 1. Camino exitoso -----------------------------------------------------------------------------------------------

    [Test]
    public async Task Un_hash_de_PasswordHasher_SHA512_se_analiza_y_su_clave_se_reproduce_con_PBKDF2()
    {
        var hash = Parse(new PasswordHasher<User>().HashPassword(new User(), Password));

        await Assert.That(hash.Algorithm).IsEqualTo("pbkdf2-sha512");
        await Assert.That(hash.Iterations).IsGreaterThanOrEqualTo(10_000);
        await Assert.That(hash.Salt.Length).IsEqualTo(16);
        await Assert.That(hash.Subkey.Length).IsEqualTo(32);
        // La clave derivada se reproduce con la sal y las iteraciones leídas: es lo que verificará Keycloak.
        var again = Rfc2898DeriveBytes.Pbkdf2(Encoding.UTF8.GetBytes(Password), hash.Salt, hash.Iterations, HashAlgorithmName.SHA512, hash.Subkey.Length);
        await Assert.That(again.SequenceEqual(hash.Subkey)).IsTrue();
    }

    [Test]
    public async Task Un_hash_SHA256_de_las_versiones_antiguas_de_Identity_se_analiza()
    {
        var salt = Random(16);
        var key = Rfc2898DeriveBytes.Pbkdf2(Encoding.UTF8.GetBytes(Password), salt, 10_000, HashAlgorithmName.SHA256, 32);

        var hash = Parse(B64(Build(1, 10_000, salt, key)));

        await Assert.That(hash.Algorithm).IsEqualTo("pbkdf2-sha256");
        await Assert.That(hash.Iterations).IsEqualTo(10_000);
        await Assert.That(hash.Salt.SequenceEqual(salt)).IsTrue();
        await Assert.That(hash.Subkey.SequenceEqual(key)).IsTrue();
    }

    [Test]
    public async Task El_PRF_0_es_pbkdf2_con_SHA1()
    {
        var hash = Parse(B64(Build(0, 1_000, Random(16), Random(32))));
        await Assert.That(hash.Algorithm).IsEqualTo("pbkdf2");
    }

    [Test]
    public async Task La_credencial_de_Keycloak_lleva_secretData_y_credentialData_como_JSON_con_la_misma_sal_clave_e_iteraciones()
    {
        var salt = Random(16);
        var key = Random(32);
        var credential = Parse(B64(Build(2, 210_000, salt, key))).ToKeycloakCredential();

        using var secret = JsonDocument.Parse(credential.SecretData);
        using var data = JsonDocument.Parse(credential.CredentialData);
        await Assert.That(secret.RootElement.GetProperty("value").GetString()).IsEqualTo(Convert.ToBase64String(key));
        await Assert.That(secret.RootElement.GetProperty("salt").GetString()).IsEqualTo(Convert.ToBase64String(salt));
        await Assert.That(data.RootElement.GetProperty("hashIterations").GetInt32()).IsEqualTo(210_000);
        await Assert.That(data.RootElement.GetProperty("algorithm").GetString()).IsEqualTo("pbkdf2-sha512");
    }

    [Test]
    public async Task Toda_credencial_que_sale_de_un_hash_valido_supera_la_guarda_y_la_de_un_hash_rechazado_no_existe()
    {
        foreach (var prf in new uint[] { 0, 1, 2 })
            await Assert.That(Parse(B64(Build(prf, 1, Random(16), Random(16)))).ToKeycloakCredential().IsValid()).IsTrue();
        // No hay forma de construir un IdentityV3Hash sin TryParse: el constructor es privado.
        await Assert.That(typeof(IdentityV3Hash).GetConstructors().Length).IsEqualTo(0);
    }

    // ---- 2. Validaciones ------------------------------------------------------------------------------------------------

    [Test]
    public async Task Un_hash_v2_o_de_un_formato_desconocido_se_rechaza_con_su_motivo()
    {
        var v2 = new byte[1 + 16 + 32];
        v2[0] = 0x00;
        await Assert.That(ReasonOf(B64(v2))).IsEqualTo(IdentityV3Hash.FormatV2);

        var v3 = Build(2, 100_000, Random(16), Random(32));
        v3[0] = 0x02;
        await Assert.That(ReasonOf(B64(v3))).IsEqualTo(IdentityV3Hash.UnknownFormat);
    }

    [Test]
    public async Task Un_PRF_que_Keycloak_no_conoce_se_rechaza()
    {
        await Assert.That(ReasonOf(B64(Build(3, 100_000, Random(16), Random(32))))).IsEqualTo(IdentityV3Hash.UnsupportedPrf);
    }

    [Test]
    [Arguments(0u)]
    [Arguments(2_147_483_648u)]
    [Arguments(uint.MaxValue)]
    public async Task Las_iteraciones_a_cero_o_por_encima_de_int_MaxValue_se_rechazan(uint iterations)
    {
        await Assert.That(ReasonOf(B64(Build(2, iterations, Random(16), Random(32))))).IsEqualTo(IdentityV3Hash.InvalidIterations);
    }

    // ---- 3. Casos límite ------------------------------------------------------------------------------------------------

    [Test]
    public async Task Sal_y_clave_de_exactamente_16_bytes_se_aceptan_y_de_15_no()
    {
        await Assert.That(Parse(B64(Build(2, 1, Random(16), Random(16)))).Subkey.Length).IsEqualTo(16);
        await Assert.That(ReasonOf(B64(Build(2, 1, Random(15), Random(32))))).IsEqualTo(IdentityV3Hash.ShortSalt);
        await Assert.That(ReasonOf(B64(Build(2, 1, Random(16), Random(15))))).IsEqualTo(IdentityV3Hash.ShortKey);
    }

    [Test]
    public async Task Una_sal_vacia_se_rechaza_como_sal_corta()
    {
        await Assert.That(ReasonOf(B64(Build(2, 100_000, [], Random(32))))).IsEqualTo(IdentityV3Hash.ShortSalt);
    }

    [Test]
    public async Task Las_iteraciones_maximas_de_int_se_aceptan()
    {
        await Assert.That(Parse(B64(Build(2, int.MaxValue, Random(16), Random(32)))).Iterations).IsEqualTo(int.MaxValue);
    }

    [Test]
    public async Task Una_clave_larga_se_conserva_entera()
    {
        await Assert.That(Parse(B64(Build(2, 1, Random(16), Random(64)))).Subkey.Length).IsEqualTo(64);
    }

    // ---- 4. Errores -----------------------------------------------------------------------------------------------------

    [Test]
    public async Task Un_hash_nulo_o_vacio_no_tiene_hash()
    {
        await Assert.That(ReasonOf(null)).IsEqualTo(IdentityV3Hash.NoHash);
        await Assert.That(ReasonOf("")).IsEqualTo(IdentityV3Hash.NoHash);
    }

    [Test]
    [Arguments("esto no es base64 !!")]
    [Arguments("AQ=")]
    [Arguments("AQAAAAEAAYag====")]
    public async Task Un_base64_invalido_se_rechaza(string text)
    {
        await Assert.That(ReasonOf(text)).IsEqualTo(IdentityV3Hash.NotBase64);
    }

    [Test]
    public async Task Un_hash_truncado_se_rechaza_en_la_cabecera_o_en_la_sal()
    {
        // Solo el byte de versión y parte de la cabecera.
        await Assert.That(ReasonOf(B64([0x01]))).IsEqualTo(IdentityV3Hash.Truncated);
        await Assert.That(ReasonOf(B64(Build(2, 100_000, Random(16), Random(32))[..12]))).IsEqualTo(IdentityV3Hash.Truncated);
        // La cabecera dice 64 bytes de sal pero solo hay 20 de datos.
        await Assert.That(ReasonOf(B64(Build(2, 100_000, Random(8), Random(12), declaredSaltLength: 64)))).IsEqualTo(IdentityV3Hash.Truncated);
        // Sal completa y clave cortada.
        await Assert.That(ReasonOf(B64(Build(2, 100_000, Random(16), Random(32))[..(13 + 16 + 5)]))).IsEqualTo(IdentityV3Hash.ShortKey);
    }

    // ---- 5. Comportamientos negativos ----------------------------------------------------------------------------------

    [Test]
    public async Task El_motivo_del_fallo_no_contiene_el_hash_ni_la_contrasena()
    {
        var hash = new PasswordHasher<User>().HashPassword(new User(), Password);
        var broken = hash[..^8] + "!!";
        var reason = ReasonOf(broken);
        await Assert.That(reason.Contains(broken[..16])).IsFalse();
        await Assert.That(reason.Contains(Password)).IsFalse();
    }

    [Test]
    public async Task La_conversion_no_incluye_la_contrasena_en_claro()
    {
        var credential = Parse(new PasswordHasher<User>().HashPassword(new User(), Password)).ToKeycloakCredential();
        await Assert.That(credential.SecretData.Contains(Password)).IsFalse();
        await Assert.That(credential.CredentialData.Contains(Password)).IsFalse();
    }

    // ---- 6. Interacciones -------------------------------------------------------------------------------------------------

    [Test]
    public async Task Un_hash_de_Identity_con_otras_iteraciones_sigue_verificandose_con_la_clave_importada()
    {
        // Lo que Identity acepta (y Keycloak recibe) es coherente: la misma sal, iteraciones y PRF dan la misma clave.
        var salt = Random(16);
        const uint iterations = 25_000;
        var key = Rfc2898DeriveBytes.Pbkdf2(Encoding.UTF8.GetBytes(Password), salt, (int)iterations, HashAlgorithmName.SHA256, 32);
        var encoded = B64(Build(1, iterations, salt, key));

        await Assert.That(new PasswordHasher<User>().VerifyHashedPassword(new User(), encoded, Password))
            .IsNotEqualTo(PasswordVerificationResult.Failed);
        var parsed = Parse(encoded);
        var reproduced = Rfc2898DeriveBytes.Pbkdf2(Encoding.UTF8.GetBytes(Password), parsed.Salt, parsed.Iterations, HashAlgorithmName.SHA256, parsed.Subkey.Length);
        await Assert.That(reproduced.SequenceEqual(key)).IsTrue();
    }
}
