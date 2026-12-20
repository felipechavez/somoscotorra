namespace SomosCotorra.Api.Auth.Idp;

/// <summary>Usuario de Keycloak tal como lo necesita la API. Sin más campos que los imprescindibles (privacidad).</summary>
public sealed record IdpUser(string Id, string? Email, string? DisplayName, bool Enabled, DateTimeOffset? CreatedAt = null);

/// <summary>Sesión de SSO de un usuario de Keycloak.</summary>
public sealed record IdpSession(string Id, DateTimeOffset Start);

/// <summary>
/// Credencial de un usuario de Keycloak, solo con lo que la API necesita: nunca los datos secretos ni el valor. <c>Type</c> es el
/// de Keycloak (<c>password</c>, <c>otp</c>, <c>webauthn</c>, <c>webauthn-passwordless</c>, <c>recovery-authn-codes</c>…).
/// <c>RemainingCodes</c> solo se informa en los códigos de recuperación.
/// </summary>
public sealed record IdpCredential(string Id, string Type, string? Label, DateTimeOffset? CreatedAt, int? RemainingCodes = null);

/// <summary>
/// Fallo de la Admin API de Keycloak (red, tiempo o respuesta no válida). El mensaje no lleva datos personales.
/// <paramref name="status"/> es el código HTTP de la respuesta, si la hubo.
/// </summary>
public sealed class IdpAdminException(string message, Exception? inner = null, int? status = null, string? field = null, string? reason = null)
    : Exception(message, inner)
{
    public int? Status { get; } = status;

    /// <summary>Campo al que Keycloak atribuye un 400 (<c>email</c>, <c>username</c>…), solo si es un identificador fijo.</summary>
    public string? Field { get; } = field;

    /// <summary>Código de error de Keycloak de un 400 (p. ej. <c>error-invalid-email</c>), solo si es un identificador fijo.</summary>
    public string? Reason { get; } = reason;
}

/// <summary>
/// Cliente de la Admin API de Keycloak con la cuenta de servicio de la API (RF-10 a RF-16). Todas las operaciones tienen un
/// tope de tiempo; un fallo lanza <see cref="IdpAdminException"/>. Los métodos de cierre de sesión se usan en «mejor esfuerzo».
/// </summary>
public interface IIdpAdminClient
{
    /// <summary>Crea el usuario y devuelve su id de Keycloak (el <c>sub</c>).</summary>
    Task<string> CreateUserAsync(string email, string displayName, string localUserId, CancellationToken ct);

    /// <summary>
    /// Alta cerrada (RF-29): crea el usuario con correo verificado (<c>emailVerified=true</c>, no hay SMTP), los atributos
    /// <c>displayName</c> y <c>cotorra_user_id</c> y la contraseña recibida como credencial no temporal, y devuelve su id de
    /// Keycloak. La contraseña solo viaja en el cuerpo de esta petición: nunca va a un mensaje, una excepción ni un log.
    /// Errores tipados en <see cref="IdpAdminException"/>: 400 con <see cref="IdpAdminException.Field"/> <c>password</c> (Keycloak
    /// rechaza la contraseña por su política) o <c>email</c> (rechaza el correo), 409 (ya existe) y cualquier otro fallo (503).
    /// </summary>
    Task<string> CreateUserWithPasswordAsync(string email, string displayName, string localUserId, string password, CancellationToken ct);

    /// <summary>
    /// Crea el usuario de la migración (RF-16): correo verificado (<c>emailVerified=true</c>), atributos <c>displayName</c> y
    /// <c>cotorra_user_id</c> y, si se indica, la contraseña importada. Devuelve su id de Keycloak. Un 400 (<see cref="IdpAdminException.Status"/>)
    /// es que Keycloak rechaza los datos (típicamente el correo) y un 409, que ya existe.
    /// </summary>
    Task<string> CreateMigratedUserAsync(string email, string displayName, string localUserId, IdpImportedPassword? password, CancellationToken ct);

    /// <summary>
    /// Sobrescribe en Keycloak el correo, el nombre visible y, si se indica, la credencial de contraseña con los locales
    /// (<c>idp-migrate --sync</c>). Reenvía <c>cotorra_user_id</c> para no perder el atributo. El resto de credenciales no se tocan.
    /// </summary>
    Task SyncMigratedUserAsync(string idpUserId, string email, string displayName, string localUserId, IdpImportedPassword? password, CancellationToken ct);

    /// <summary>Busca por el atributo (p. ej. <c>cotorra_user_id</c>). Null si no existe.</summary>
    Task<IdpUser?> FindByAttributeAsync(string name, string value, CancellationToken ct);

    /// <summary>Usuario por su id de Keycloak. Null solo si Keycloak responde 404; cualquier otro fallo lanza.</summary>
    Task<IdpUser?> GetUserAsync(string idpUserId, CancellationToken ct);

    Task<IdpUser?> FindByEmailAsync(string email, CancellationToken ct);

    /// <summary>Cambia correo y/o nombre visible (los nulos no se tocan).</summary>
    Task UpdateUserAsync(string idpUserId, string? email, string? displayName, CancellationToken ct);

    /// <summary>Fija una contraseña (no temporal). Solo la usa la migración, con el hash importado o una contraseña aleatoria.</summary>
    Task SetPasswordCredentialAsync(string idpUserId, string password, CancellationToken ct);

    Task DeleteUserAsync(string idpUserId, CancellationToken ct);

    /// <summary>Cierra la sesión de SSO con ese <c>sid</c>.</summary>
    Task LogoutSessionAsync(string sessionId, CancellationToken ct);

    /// <summary>Cierra todas las sesiones de SSO del usuario.</summary>
    Task LogoutUserAsync(string idpUserId, CancellationToken ct);

    Task<IReadOnlyList<IdpSession>> ListUserSessionsAsync(string idpUserId, CancellationToken ct);

    Task<IReadOnlyList<IdpUser>> ListUsersAsync(int first, int max, CancellationToken ct);

    /// <summary>Credenciales del usuario (contraseña y factores). Sin secretos.</summary>
    Task<IReadOnlyList<IdpCredential>> ListCredentialsAsync(string idpUserId, CancellationToken ct);

    /// <summary>Borra una credencial del usuario. Idempotente: si ya no existe, no falla.</summary>
    Task DeleteCredentialAsync(string idpUserId, string credentialId, CancellationToken ct);
}
