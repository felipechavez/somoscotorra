using System.Collections.Concurrent;
using SomosCotorra.Api.Auth.Idp;

namespace SomosCotorra.Api.Tests.Support;

/// <summary>
/// Doble de la Admin API de Keycloak: guarda las llamadas, mantiene usuarios, sesiones y credenciales en memoria y puede fallar
/// a demanda (toda llamada con <see cref="FailWith"/> o solo una operación con <see cref="FailOps"/>).
/// </summary>
public sealed class FakeIdpAdmin : IIdpAdminClient
{
    public sealed record Call(string Op, string? Id = null, string? Detail = null);

    private readonly ConcurrentQueue<Call> _calls = new();

    /// <summary>Si no es null, toda llamada lanza esta excepción (Keycloak caído).</summary>
    public volatile Exception? FailWith;

    /// <summary>Fallo solo de una operación (por su nombre, p. ej. «DeleteUser»).</summary>
    public ConcurrentDictionary<string, Exception> FailOps { get; } = new();

    /// <summary>Usuarios de Keycloak que devuelve <see cref="ListUsersAsync"/>, por id.</summary>
    public ConcurrentDictionary<string, IdpUser> Users { get; } = new();

    /// <summary>Sesiones de SSO por usuario de Keycloak.</summary>
    public ConcurrentDictionary<string, List<IdpSession>> Sessions { get; } = new();

    /// <summary>Credenciales por usuario de Keycloak.</summary>
    public ConcurrentDictionary<string, List<IdpCredential>> Credentials { get; } = new();

    /// <summary>Usuarios que existen pero que <see cref="ListUsersAsync"/> no devuelve (paginación inestable).</summary>
    public ConcurrentDictionary<string, byte> HiddenFromList { get; } = new();

    /// <summary>Retraso de <see cref="DeleteUserAsync"/> para provocar solapes.</summary>
    public volatile int DeleteDelayMs;

    public IReadOnlyList<Call> Calls => [.. _calls];

    public int Count(string op, string? id = null) => _calls.Count(c => c.Op == op && (id is null || c.Id == id));

    /// <summary>Vuelve al estado inicial entre pruebas que comparten la API.</summary>
    public void Reset()
    {
        _calls.Clear();
        FailWith = null;
        FailOps.Clear();
        Users.Clear();
        Sessions.Clear();
        Credentials.Clear();
        HiddenFromList.Clear();
        DeleteDelayMs = 0;
    }

    private Task Record(string op, string? id = null, string? detail = null)
    {
        _calls.Enqueue(new Call(op, id, detail));
        if (FailWith is { } failure) return Task.FromException(failure);
        return FailOps.TryGetValue(op, out var opFailure) ? Task.FromException(opFailure) : Task.CompletedTask;
    }

    public async Task<string> CreateUserAsync(string email, string displayName, string localUserId, CancellationToken ct)
    {
        await Record("CreateUser", localUserId);
        return Guid.NewGuid().ToString();
    }

    public async Task<IdpUser?> FindByAttributeAsync(string name, string value, CancellationToken ct)
    {
        await Record("FindByAttribute", value);
        return null;
    }

    public async Task<IdpUser?> GetUserAsync(string idpUserId, CancellationToken ct)
    {
        await Record("GetUser", idpUserId);
        return Users.GetValueOrDefault(idpUserId);
    }

    public async Task<IdpUser?> FindByEmailAsync(string email, CancellationToken ct)
    {
        await Record("FindByEmail");
        return null;
    }

    public Task UpdateUserAsync(string idpUserId, string? email, string? displayName, CancellationToken ct) =>
        Record("UpdateUser", idpUserId, email);

    public Task SetPasswordCredentialAsync(string idpUserId, string password, CancellationToken ct) =>
        Record("SetPassword", idpUserId);

    public async Task DeleteUserAsync(string idpUserId, CancellationToken ct)
    {
        await Record("DeleteUser", idpUserId);
        if (DeleteDelayMs > 0) await Task.Delay(DeleteDelayMs, ct);
        Users.TryRemove(idpUserId, out _);
    }

    public Task LogoutSessionAsync(string sessionId, CancellationToken ct) => Record("LogoutSession", sessionId);
    public Task LogoutUserAsync(string idpUserId, CancellationToken ct) => Record("LogoutUser", idpUserId);

    public async Task<IReadOnlyList<IdpSession>> ListUserSessionsAsync(string idpUserId, CancellationToken ct)
    {
        await Record("ListUserSessions", idpUserId);
        return Sessions.TryGetValue(idpUserId, out var sessions) ? [.. sessions] : [];
    }

    public async Task<IReadOnlyList<IdpUser>> ListUsersAsync(int first, int max, CancellationToken ct)
    {
        await Record("ListUsers", detail: $"{first}/{max}");
        return [.. Users.Values.Where(u => !HiddenFromList.ContainsKey(u.Id)).OrderBy(u => u.Id, StringComparer.Ordinal).Skip(first).Take(max)];
    }

    public async Task<IReadOnlyList<IdpCredential>> ListCredentialsAsync(string idpUserId, CancellationToken ct)
    {
        await Record("ListCredentials", idpUserId);
        return Credentials.TryGetValue(idpUserId, out var credentials) ? [.. credentials] : [];
    }

    public async Task DeleteCredentialAsync(string idpUserId, string credentialId, CancellationToken ct)
    {
        await Record("DeleteCredential", idpUserId, credentialId);
        if (Credentials.TryGetValue(idpUserId, out var credentials)) credentials.RemoveAll(c => c.Id == credentialId);
    }

    public Task SetRegistrationAllowedAsync(bool allowed, CancellationToken ct) => Record("SetRegistration", allowed.ToString());
}
