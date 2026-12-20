using System.Security.Claims;
using System.Security.Cryptography;
using System.Text;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using Microsoft.IdentityModel.JsonWebTokens;
using Microsoft.IdentityModel.Tokens;
using SomosCotorra.Api.Common;
using SomosCotorra.Api.Data;

namespace SomosCotorra.Api.Auth;

public sealed record IssuedRefreshToken(string Value, DateTimeOffset ExpiresAt);

public sealed record RotationResult(User User, IssuedRefreshToken Refresh, DateTimeOffset? ReauthenticatedAt = null);

/// <summary>Familia de refresh activa de una cookie: su dueño y el <c>sid</c> de Keycloak, si lo tiene.</summary>
public sealed record ActiveFamily(Guid FamilyId, Guid UserId, string? IdpSessionId);

/// <summary>Sesión que acaba de revocarse (cierre de sesión): su dueño y el <c>sid</c> de Keycloak, si lo tenía.</summary>
public sealed record RevokedSession(Guid UserId, string? IdpSessionId);

public sealed class TokenService(
    IOptions<JwtOptions> jwtOptions,
    IOptions<AuthOptions> authOptions,
    SomosCotorraDbContext db,
    TimeProvider time,
    ILogger<TokenService> logger)
{
    /// <summary>
    /// Crea el JWT de acceso (vida corta) y devuelve también su duración en segundos. Si la familia se reautenticó dentro de
    /// <c>Auth:ReauthMinutes</c>, añade el claim <c>rat</c> (RF-12).
    /// </summary>
    public (string Token, int ExpiresInSeconds) CreateAccessToken(User user, DateTimeOffset? reauthenticatedAt = null)
    {
        var jwt = jwtOptions.Value;
        var now = time.GetUtcNow();
        List<Claim> claims =
        [
            new Claim(JwtRegisteredClaimNames.Sub, user.Id.ToString()),
            new Claim(JwtRegisteredClaimNames.Jti, Guid.NewGuid().ToString()),
            // Huella del SecurityStamp: cambiar la contraseña o cerrar todas las sesiones la invalida (SessionValidator).
            new Claim(SessionValidator.StampClaim, Hash(user.SecurityStamp ?? string.Empty)),
        ];
        if (reauthenticatedAt is { } at && at <= now.AddSeconds(30) && at > now.AddMinutes(-authOptions.Value.ReauthMinutes))
            claims.Add(new Claim(RecentAuth.Claim, at.ToUnixTimeSeconds().ToString(System.Globalization.CultureInfo.InvariantCulture), ClaimValueTypes.Integer64));
        var descriptor = new SecurityTokenDescriptor
        {
            Subject = new ClaimsIdentity(claims),
            Issuer = jwt.Issuer,
            Audience = jwt.Audience,
            NotBefore = now.UtcDateTime,
            Expires = now.AddMinutes(jwt.AccessTokenMinutes).UtcDateTime,
            SigningCredentials = new SigningCredentials(
                new SymmetricSecurityKey(Encoding.UTF8.GetBytes(jwt.SigningKey)), SecurityAlgorithms.HmacSha256),
        };
        return (new JsonWebTokenHandler().CreateToken(descriptor), jwt.AccessTokenMinutes * 60);
    }

    public static string Hash(string value) =>
        Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(value))).ToLowerInvariant();

    /// <summary>Emite un refresh token nuevo en la familia indicada. Guarda solo su hash.</summary>
    public async Task<IssuedRefreshToken> IssueRefreshTokenAsync(
        Guid userId, Guid familyId, CancellationToken ct, string? idpSessionId = null, DateTimeOffset? reauthenticatedAt = null)
    {
        var now = time.GetUtcNow();
        var value = Base64Url(RandomNumberGenerator.GetBytes(32));
        var expires = now.AddDays(authOptions.Value.RefreshTokenDays);
        db.RefreshTokens.Add(new RefreshToken
        {
            Id = Guid.NewGuid(),
            UserId = userId,
            FamilyId = familyId,
            TokenHash = Hash(value),
            CreatedAt = now,
            ExpiresAt = expires,
            IdpSessionId = idpSessionId,
            ReauthenticatedAt = reauthenticatedAt,
        });
        await db.SaveChangesAsync(ct);
        return new IssuedRefreshToken(value, expires);
    }

    /// <summary>
    /// Rota un refresh token. El «claim» es un UPDATE condicional atómico: solo una petición concurrente
    /// puede gastar el token. Si se presenta uno ya usado, se revoca toda la familia.
    /// Devuelve null si el token no es válido.
    /// </summary>
    public async Task<RotationResult?> RotateAsync(string presented, CancellationToken ct)
    {
        var hash = Hash(presented);
        var now = time.GetUtcNow();
        await using var tx = await db.Database.BeginTransactionAsync(ct);

        var claimed = await db.RefreshTokens
            .Where(t => t.TokenHash == hash && t.UsedAt == null && t.RevokedAt == null && t.ExpiresAt > now)
            .ExecuteUpdateAsync(s => s.SetProperty(t => t.UsedAt, (DateTimeOffset?)now), ct);

        var current = await db.RefreshTokens.AsNoTracking().FirstOrDefaultAsync(t => t.TokenHash == hash, ct);
        if (current is null) return null;

        if (claimed == 0)
        {
            if (current.UsedAt is not null)
            {
                logger.LogWarning("Reutilización de refresh token detectada; se revoca la familia {FamilyId} del usuario {UserId}.",
                    current.FamilyId, current.UserId);
                await RevokeFamilyAsync(current.FamilyId, ct);
                await tx.CommitAsync(ct);
            }
            return null;
        }

        var user = await db.Users.FirstOrDefaultAsync(u => u.Id == current.UserId, ct);
        // Una cuenta borrada o deshabilitada en Keycloak (RF-15) no refresca.
        if (user is null || user.DeletedAt is not null || user.IdpDisabledAt is not null) return null;

        // El sid de Keycloak y la última reautenticación son de la familia: se conservan al rotar.
        var refresh = await IssueRefreshTokenAsync(user.Id, current.FamilyId, ct, current.IdpSessionId, current.ReauthenticatedAt);
        await tx.CommitAsync(ct);
        return new RotationResult(user, refresh, current.ReauthenticatedAt);
    }

    /// <summary>
    /// Revoca la familia del token presentado (logout). Idempotente. Devuelve el dueño y el <c>sid</c> de Keycloak de la
    /// familia (leídos antes de revocar), o null si el token no existe.
    /// </summary>
    public async Task<RevokedSession?> RevokeByTokenAsync(string presented, CancellationToken ct)
    {
        var hash = Hash(presented);
        var family = await db.RefreshTokens.AsNoTracking()
            .Where(t => t.TokenHash == hash).Select(t => new { t.FamilyId, t.UserId }).FirstOrDefaultAsync(ct);
        if (family is null) return null;

        var sid = await db.RefreshTokens.AsNoTracking()
            .Where(t => t.FamilyId == family.FamilyId && t.IdpSessionId != null)
            .Select(t => t.IdpSessionId).FirstOrDefaultAsync(ct);
        await RevokeFamilyAsync(family.FamilyId, ct);
        return new RevokedSession(family.UserId, sid);
    }

    /// <summary>Familia vigente (no revocada ni caducada) del refresh token presentado, sea de quien sea.</summary>
    public async Task<ActiveFamily?> FindActiveFamilyAsync(string presented, CancellationToken ct)
    {
        var hash = Hash(presented);
        var now = time.GetUtcNow();
        var family = await db.RefreshTokens.AsNoTracking()
            .Where(t => t.TokenHash == hash && t.RevokedAt == null && t.ExpiresAt > now)
            .Select(t => new { t.FamilyId, t.UserId }).FirstOrDefaultAsync(ct);
        if (family is null) return null;

        var sid = await db.RefreshTokens.AsNoTracking()
            .Where(t => t.FamilyId == family.FamilyId && t.IdpSessionId != null)
            .Select(t => t.IdpSessionId).FirstOrDefaultAsync(ct);
        return new ActiveFamily(family.FamilyId, family.UserId, sid);
    }

    /// <summary>Dueño de una familia no revocada ni caducada, o null.</summary>
    public async Task<Guid?> FindActiveFamilyOwnerAsync(Guid familyId, CancellationToken ct) =>
        (await GetActiveFamilyAsync(familyId, ct))?.UserId;

    /// <summary>Familia no revocada ni caducada (dueño y <c>sid</c> de Keycloak), o null.</summary>
    public async Task<ActiveFamily?> GetActiveFamilyAsync(Guid familyId, CancellationToken ct)
    {
        var now = time.GetUtcNow();
        var owner = await db.RefreshTokens.AsNoTracking()
            .Where(t => t.FamilyId == familyId && t.RevokedAt == null && t.ExpiresAt > now)
            .Select(t => (Guid?)t.UserId).FirstOrDefaultAsync(ct);
        if (owner is null) return null;
        var sid = await db.RefreshTokens.AsNoTracking()
            .Where(t => t.FamilyId == familyId && t.IdpSessionId != null)
            .Select(t => t.IdpSessionId).FirstOrDefaultAsync(ct);
        return new ActiveFamily(familyId, owner.Value, sid);
    }

    /// <summary>Marca la reautenticación (con segundo factor) de una familia activa.</summary>
    public Task<int> MarkReauthenticatedAsync(Guid familyId, CancellationToken ct)
    {
        var now = time.GetUtcNow();
        return db.RefreshTokens
            .Where(t => t.FamilyId == familyId && t.RevokedAt == null)
            .ExecuteUpdateAsync(s => s.SetProperty(t => t.ReauthenticatedAt, (DateTimeOffset?)now), ct);
    }

    /// <summary>
    /// Familia vigente del usuario que se reautenticó exactamente en el segundo indicado (el claim <c>rat</c> del access token).
    /// Sirve donde la cookie de refresh no viaja (fuera de <c>/api/auth</c>) para saber cuál es la sesión actual. Null si no
    /// hay ninguna: quien llama debe tratarlo como «ninguna sesión que conservar».
    /// </summary>
    public async Task<ActiveFamily?> FindActiveFamilyByReauthAsync(Guid userId, DateTimeOffset reauthenticatedAt, CancellationToken ct)
    {
        var now = time.GetUtcNow();
        var from = DateTimeOffset.FromUnixTimeSeconds(reauthenticatedAt.ToUnixTimeSeconds());
        var to = from.AddSeconds(1);
        var family = await db.RefreshTokens.AsNoTracking()
            .Where(t => t.UserId == userId && t.RevokedAt == null && t.ExpiresAt > now
                && t.ReauthenticatedAt >= from && t.ReauthenticatedAt < to)
            .Select(t => new { t.FamilyId, t.IdpSessionId }).FirstOrDefaultAsync(ct);
        if (family is null) return null;
        var sid = family.IdpSessionId ?? await db.RefreshTokens.AsNoTracking()
            .Where(t => t.FamilyId == family.FamilyId && t.IdpSessionId != null)
            .Select(t => t.IdpSessionId).FirstOrDefaultAsync(ct);
        return new ActiveFamily(family.FamilyId, userId, sid);
    }

    /// <summary>Familia vigente (no revocada ni caducada) del refresh token presentado, si es del usuario indicado.</summary>
    public async Task<Guid?> FindActiveFamilyAsync(string presented, Guid userId, CancellationToken ct)
    {
        var hash = Hash(presented);
        var now = time.GetUtcNow();
        return await db.RefreshTokens.AsNoTracking()
            .Where(t => t.TokenHash == hash && t.UserId == userId && t.RevokedAt == null && t.ExpiresAt > now)
            .Select(t => (Guid?)t.FamilyId).FirstOrDefaultAsync(ct);
    }

    /// <summary>Revoca todas las familias del usuario salvo, si se indica, <paramref name="exceptFamily"/>.</summary>
    public Task<int> RevokeAllAsync(Guid userId, Guid? exceptFamily, CancellationToken ct)
    {
        var now = time.GetUtcNow();
        return db.RefreshTokens
            .Where(t => t.UserId == userId && t.RevokedAt == null && (exceptFamily == null || t.FamilyId != exceptFamily))
            .ExecuteUpdateAsync(s => s.SetProperty(t => t.RevokedAt, (DateTimeOffset?)now), ct);
    }

    /// <summary>Borra todos los refresh tokens del usuario (borrado de cuenta).</summary>
    public Task<int> DeleteAllAsync(Guid userId, CancellationToken ct) =>
        db.RefreshTokens.Where(t => t.UserId == userId).ExecuteDeleteAsync(ct);

    private Task<int> RevokeFamilyAsync(Guid familyId, CancellationToken ct)
    {
        var now = time.GetUtcNow();
        return db.RefreshTokens
            .Where(t => t.FamilyId == familyId && t.RevokedAt == null)
            .ExecuteUpdateAsync(s => s.SetProperty(t => t.RevokedAt, (DateTimeOffset?)now), ct);
    }

    public static string Base64Url(byte[] bytes) =>
        Convert.ToBase64String(bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_');
}
