using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using SomosCotorra.Api.Auth;

namespace SomosCotorra.Api.Tests.Support;

/// <summary>
/// Hace fallar con un conflicto de concurrencia el guardado de cualquier <see cref="User"/> modificado mientras está armado
/// (Identity lo convierte en un <c>IdentityResult</c> fallido, como al rotar el stamp en una carrera real).
/// </summary>
public sealed class UserUpdateFault : SaveChangesInterceptor
{
    public volatile bool Armed;

    public override ValueTask<InterceptionResult<int>> SavingChangesAsync(
        DbContextEventData eventData, InterceptionResult<int> result, CancellationToken cancellationToken = default)
    {
        if (Armed && eventData.Context!.ChangeTracker.Entries<User>().Any(e => e.State == EntityState.Modified))
            throw new DbUpdateConcurrencyException("fallo simulado");
        return ValueTask.FromResult(result);
    }
}
