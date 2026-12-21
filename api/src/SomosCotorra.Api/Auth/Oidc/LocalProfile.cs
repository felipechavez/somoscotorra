using System.Data;
using System.Net.Mail;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;
using SomosCotorra.Api.Common;
using SomosCotorra.Api.Data;
using SomosCotorra.Api.Invites;
using SomosCotorra.Api.Realtime;
using SomosCotorra.Api.Servers;

namespace SomosCotorra.Api.Auth.Oidc;

public enum ProfileOutcome
{
    /// <summary>Hay perfil local (existente o recién creado).</summary>
    Ok,

    /// <summary>No es el primer usuario y no hay invitación válida (RF-09, 4).</summary>
    InviteRequired,

    /// <summary>Ya hay un usuario local activo con ese correo y no se vincula (RF-09, 5).</summary>
    Conflict,

    /// <summary>Falta el correo o no es válido: no se puede crear el perfil.</summary>
    Invalid,
}

public sealed record ProfileResult(ProfileOutcome Outcome, User? User = null);

/// <summary>
/// Alta del perfil local de un usuario de Keycloak sin vínculo (RF-09). Reutiliza el bloqueo consultivo del registro, el
/// consumo de invitaciones y el anuncio de ingreso; el usuario se crea sin contraseña y con el vínculo (<c>keycloak</c>, <c>sub</c>).
/// </summary>
internal static class LocalProfile
{
    public const string Provider = "keycloak";

    /// <summary>Usuario local vinculado a ese <c>sub</c>, o null.</summary>
    public static async Task<User?> FindLinkedAsync(SomosCotorraDbContext db, string sub, CancellationToken ct) =>
        await db.UserLogins.AsNoTracking().Where(l => l.LoginProvider == Provider && l.ProviderKey == sub)
            .Join(db.Users, l => l.UserId, u => u.Id, (_, u) => u).FirstOrDefaultAsync(ct);

    /// <summary>Añade al usuario como miembro del servidor de la invitación (dentro de la transacción del alta).</summary>
    internal static async Task AddMemberAsync(SomosCotorraDbContext db, Guid serverId, Guid userId, DateTimeOffset now, CancellationToken ct)
    {
        db.Members.Add(new Member { ServerId = serverId, UserId = userId, Role = ServerRole.Member, JoinedAt = now });
        await db.SaveChangesAsync(ct);
    }

    public static async Task<ProfileResult> EnsureAsync(
        SomosCotorraDbContext db, UserManager<User> users, RealtimeNotifier notifier, TimeProvider time,
        string sub, string? email, string? displayName, string? inviteCode, CancellationToken ct)
    {
        var now = time.GetUtcNow();
        await using var tx = await db.Database.BeginTransactionAsync(IsolationLevel.ReadCommitted, ct);
        await db.Database.ExecuteSqlAsync($"SELECT pg_advisory_xact_lock({AuthEndpoints.RegistrationLockKey})", ct);

        // 1. Otra petición simultánea pudo crear el vínculo mientras esperábamos el bloqueo.
        var existing = await FindLinkedAsync(db, sub, ct);
        if (existing is not null) return new ProfileResult(ProfileOutcome.Ok, existing);

        // 2. a 4. Primer usuario, invitación e invitación obligatoria.
        var firstUser = !await db.Users.AnyAsync(ct);
        Guid? serverId = null;
        if (!string.IsNullOrWhiteSpace(inviteCode)) serverId = await InviteEndpoints.ConsumeAsync(db, inviteCode, now, ct);
        if (serverId is null && !firstUser) return new ProfileResult(ProfileOutcome.InviteRequired);

        var address = email?.Trim() ?? string.Empty;
        if (address.Length is 0 or > 256 || !MailAddress.TryCreate(address, out var parsed) || parsed.Address != address)
            return new ProfileResult(ProfileOutcome.Invalid);

        // 5. Un usuario local con ese correo y sin vínculo no se toma por la misma persona.
        if (await users.FindByEmailAsync(address) is not null) return new ProfileResult(ProfileOutcome.Conflict);

        // 6. El nombre viene de Keycloak: si no pasa la validación local, se usa uno genérico.
        var errors = new ValidationErrors();
        var name = errors.Name("displayName", displayName, 32);
        var user = new User
        {
            Id = Guid.NewGuid(), UserName = address, Email = address,
            DisplayName = errors.Any ? "Usuario" : name, CreatedAt = now,
        };
        var created = await users.CreateAsync(user);
        if (!created.Succeeded)
            return new ProfileResult(created.Errors.Any(e => e.Code is "DuplicateEmail" or "DuplicateUserName")
                ? ProfileOutcome.Conflict : ProfileOutcome.Invalid);
        var linked = await users.AddLoginAsync(user, new UserLoginInfo(Provider, sub, Provider));
        if (!linked.Succeeded) return new ProfileResult(ProfileOutcome.Invalid);

        if (serverId is not null) await AddMemberAsync(db, serverId.Value, user.Id, now, ct);
        await tx.CommitAsync(ct);

        // 7. Tras el commit: los demás miembros reciben MemberJoined.
        if (serverId is not null) await InviteEndpoints.AnnounceJoinAsync(db, notifier, serverId.Value, user.Id, now, ct);
        return new ProfileResult(ProfileOutcome.Ok, user);
    }
}
