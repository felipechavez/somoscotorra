using Microsoft.AspNetCore.Identity;

namespace SomosCotorra.Api.Auth;

public class User : IdentityUser<Guid>
{
    public string DisplayName { get; set; } = string.Empty;
    public DateTimeOffset CreatedAt { get; set; }

    /// <summary>Cuenta borrada (anonimizada). La fila se conserva por las claves foráneas de mensajes, adjuntos y moderación.</summary>
    public DateTimeOffset? DeletedAt { get; set; }

    /// <summary>Identificador del avatar vigente; forma parte de la clave del objeto. Null si no tiene.</summary>
    public Guid? AvatarId { get; set; }
    public string? AvatarContentType { get; set; }

    /// <summary>Cuenta deshabilitada en Keycloak (la marca la reconciliación). No puede abrir sesión ni refrescar.</summary>
    public DateTimeOffset? IdpDisabledAt { get; set; }

    /// <summary>
    /// <c>createdDate</c> de la última contraseña de Keycloak que la API conoce (RF-06). Null hasta la primera comprobación.
    /// </summary>
    public DateTimeOffset? IdpPasswordChangedAt { get; set; }
}

public class RefreshToken
{
    public Guid Id { get; set; }
    public Guid UserId { get; set; }

    /// <summary>Todos los tokens derivados de un mismo login comparten familia.</summary>
    public Guid FamilyId { get; set; }

    /// <summary>SHA-256 (hex) del token opaco; el valor en claro nunca se guarda.</summary>
    public string TokenHash { get; set; } = string.Empty;
    public DateTimeOffset CreatedAt { get; set; }
    public DateTimeOffset ExpiresAt { get; set; }
    public DateTimeOffset? UsedAt { get; set; }
    public DateTimeOffset? RevokedAt { get; set; }

    /// <summary>Id de la sesión de Keycloak (<c>sid</c>) de esta familia, si entró por OIDC. Se copia al rotar.</summary>
    public string? IdpSessionId { get; set; }

    /// <summary>Última reautenticación con segundo factor de la familia (RF-12). Se copia al rotar.</summary>
    public DateTimeOffset? ReauthenticatedAt { get; set; }
}

/// <summary>Baja pendiente de un usuario en Keycloak (outbox, en el patrón de <c>VoiceCleanups</c>). Sin clave foránea.</summary>
public class IdpUserDeletion
{
    public Guid Id { get; set; }
    public string KeycloakUserId { get; set; } = string.Empty;
    public DateTimeOffset EnqueuedAt { get; set; }
    public int Attempts { get; set; }
    public DateTimeOffset NextAttemptAt { get; set; }
}
