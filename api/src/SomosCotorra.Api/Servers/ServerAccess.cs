using System.Security.Claims;
using Microsoft.EntityFrameworkCore;
using SomosCotorra.Api.Common;
using SomosCotorra.Api.Data;

namespace SomosCotorra.Api.Servers;

public static class ServerAccess
{
    /// <summary>
    /// Comprueba que el usuario es miembro del servidor con al menos el rol indicado.
    /// No miembro: 404 (no se revela la existencia del servidor). Miembro sin permiso: 403.
    /// </summary>
    public static async Task<(Member? Member, IResult? Error)> RequireAsync(
        SomosCotorraDbContext db, Guid serverId, ClaimsPrincipal principal, ServerRole minimum, CancellationToken ct)
    {
        var userId = principal.GetUserId();
        var member = await db.Members.AsNoTracking()
            .FirstOrDefaultAsync(m => m.ServerId == serverId && m.UserId == userId, ct);

        if (member is null) return (null, ApiResults.NotFound("El servidor no existe."));
        if (member.Role < minimum) return (null, ApiResults.Forbidden());
        return (member, null);
    }
}
