using System.Buffers.Binary;
using System.Text.Json;

namespace SomosCotorra.Api.Auth.Idp;

/// <summary>
/// Contraseña ya hasheada, en el formato de las credenciales de Keycloak: <c>secretData</c> y <c>credentialData</c> son
/// cadenas JSON, tal como las exporta e importa Keycloak. Nunca se registra ni se imprime.
/// </summary>
public sealed record IdpImportedPassword(string SecretData, string CredentialData);

/// <summary>
/// Hash de contraseña de ASP.NET Core Identity en formato v3 (RF-16): byte 0 = 0x01, PRF, iteraciones y longitud de la sal en
/// uint32 big-endian, la sal y la clave derivada. Se traduce a una credencial PBKDF2 de Keycloak con la misma sal e iteraciones,
/// así la contraseña original sigue valiendo sin conocerla. Las comprobaciones de longitud son las mismas que hace Identity al
/// verificar (sal y clave de al menos 16 bytes): lo que Identity no habría aceptado nunca no se migra.
/// </summary>
public sealed record IdentityV3Hash(string Algorithm, int Iterations, byte[] Salt, byte[] Subkey)
{
    // Motivos fijos (sin datos del usuario) para la lista «requiere alternativa».
    public const string NoHash = "sin-hash";
    public const string NotBase64 = "base64-invalido";
    public const string FormatV2 = "formato-v2";
    public const string UnknownFormat = "formato-desconocido";
    public const string Truncated = "hash-truncado";
    public const string ShortSalt = "sal-corta";
    public const string ShortKey = "clave-corta";
    public const string UnsupportedPrf = "prf-no-soportado";
    public const string InvalidIterations = "iteraciones-invalidas";

    private const int HeaderLength = 13;
    private const int MinimumLength = 16;

    /// <summary>Analiza el hash en base64. Si falla, <paramref name="reason"/> es uno de los motivos fijos.</summary>
    public static bool TryParse(string? base64, out IdentityV3Hash? hash, out string reason)
    {
        hash = null;
        if (string.IsNullOrEmpty(base64)) { reason = NoHash; return false; }

        var bytes = new byte[base64.Length * 3 / 4 + 3];
        if (!Convert.TryFromBase64String(base64, bytes, out var written)) { reason = NotBase64; return false; }
        var data = bytes.AsSpan(0, written);

        if (data.Length == 0) { reason = NoHash; return false; }
        if (data[0] == 0x00) { reason = FormatV2; return false; }
        if (data[0] != 0x01) { reason = UnknownFormat; return false; }
        if (data.Length < HeaderLength) { reason = Truncated; return false; }

        var prf = BinaryPrimitives.ReadUInt32BigEndian(data[1..]);
        var iterations = BinaryPrimitives.ReadUInt32BigEndian(data[5..]);
        var saltLength = BinaryPrimitives.ReadUInt32BigEndian(data[9..]);

        var algorithm = prf switch
        {
            0 => "pbkdf2",
            1 => "pbkdf2-sha256",
            2 => "pbkdf2-sha512",
            _ => null,
        };
        if (algorithm is null) { reason = UnsupportedPrf; return false; }
        // Keycloak lee las iteraciones como int.
        if (iterations is 0 or > int.MaxValue) { reason = InvalidIterations; return false; }
        if (saltLength < MinimumLength) { reason = ShortSalt; return false; }
        if (saltLength > data.Length - HeaderLength) { reason = Truncated; return false; }

        var subkeyLength = data.Length - HeaderLength - (int)saltLength;
        if (subkeyLength < MinimumLength) { reason = ShortKey; return false; }

        hash = new IdentityV3Hash(
            algorithm, (int)iterations,
            data.Slice(HeaderLength, (int)saltLength).ToArray(),
            data[(HeaderLength + (int)saltLength)..].ToArray());
        reason = string.Empty;
        return true;
    }

    /// <summary>Credencial de contraseña para importar en Keycloak (<c>secretData</c> y <c>credentialData</c>).</summary>
    public IdpImportedPassword ToKeycloakCredential()
    {
        var secret = JsonSerializer.Serialize(new Dictionary<string, object>
        {
            ["value"] = Convert.ToBase64String(Subkey),
            ["salt"] = Convert.ToBase64String(Salt),
            ["additionalParameters"] = new Dictionary<string, object>(),
        });
        var data = JsonSerializer.Serialize(new Dictionary<string, object>
        {
            ["hashIterations"] = Iterations,
            ["algorithm"] = Algorithm,
            ["additionalParameters"] = new Dictionary<string, object>(),
        });
        return new IdpImportedPassword(secret, data);
    }
}
