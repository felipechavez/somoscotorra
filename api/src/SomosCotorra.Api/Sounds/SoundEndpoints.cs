using System.Globalization;
using System.Security.Claims;
using System.Text;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using SomosCotorra.Api.Account;
using SomosCotorra.Api.Attachments;
using SomosCotorra.Api.Common;
using SomosCotorra.Api.Data;
using SomosCotorra.Api.Realtime;
using SomosCotorra.Api.Servers;
using SomosCotorra.Api.Voice;

namespace SomosCotorra.Api.Sounds;

/// <summary><paramref name="Audio"/> es el WAV (ver <see cref="SoundAudio"/>) en base64.</summary>
public sealed record CreateSoundRequest(string? Name, string? Emoji, string? Audio);
public sealed record SoundResponse(Guid Id, string Name, string? Emoji, int DurationMs);
public sealed record SoundListResponse(IReadOnlyList<SoundResponse> Sounds, int Max);

/// <summary>
/// Biblioteca de sonidos de un servidor: la ven sus miembros y la cambian Admin y propietario. El audio va a S3 y se lee
/// con una URL prefirmada de descarga forzada. Cuota por servidor y cola de borrado de objetos. Reproducir solo avisa
/// (SignalR) a quienes están en el canal de voz: cada cliente hace sonar el archivo por su cuenta.
/// </summary>
public static class SoundEndpoints
{
    public const int MaxNameLength = 32;
    public const int MaxEmojiLength = 32;

    /// <summary>El base64 del WAV máximo más 2 KB para el resto del JSON.</summary>
    public const int MaxBodyBytes = (SoundAudio.MaxWavBytes + 2) / 3 * 4 + 2048;

    public static void Map(IEndpointRouteBuilder app)
    {
        var group = app.MapGroup("/api/servers/{serverId:guid}/sounds").RequireAuthorization();
        group.MapGet("", List);
        group.MapPost("", Create).RequireRateLimiting("uploads");
        group.MapDelete("/{soundId:guid}", Delete);
        group.MapGet("/{soundId:guid}/audio", Audio);
        group.MapPost("/{soundId:guid}/play", Play).RequireRateLimiting("sound-play");
    }

    private static async Task<IResult> List(
        Guid serverId, ClaimsPrincipal principal, SomosCotorraDbContext db, IOptions<SoundOptions> options, CancellationToken ct)
    {
        var (_, error) = await ServerAccess.RequireAsync(db, serverId, principal, ServerRole.Member, ct);
        if (error is not null) return error;

        var sounds = await db.ServerSounds.AsNoTracking().Where(s => s.ServerId == serverId)
            .OrderBy(s => s.CreatedAt).ThenBy(s => s.Id)
            .Select(s => new SoundResponse(s.Id, s.Name, s.Emoji, s.DurationMs))
            .ToListAsync(ct);
        return Results.Ok(new SoundListResponse(sounds, options.Value.MaxPerServer));
    }

    private static async Task<IResult> Create(
        Guid serverId, HttpRequest request, ClaimsPrincipal principal, SomosCotorraDbContext db, IObjectStorage storage,
        IOptions<SoundOptions> options, IOptions<Microsoft.AspNetCore.Http.Json.JsonOptions> json, RealtimeNotifier notifier,
        TimeProvider time, ILoggerFactory loggers, CancellationToken ct)
    {
        var (member, error) = await ServerAccess.RequireAsync(db, serverId, principal, ServerRole.Admin, ct);
        if (error is not null) return error;

        var body = await AvatarEndpoints.ReadBodyAsync(request, MaxBodyBytes, ct);
        if (body is null)
            return Results.Problem(statusCode: StatusCodes.Status413PayloadTooLarge, title: "Sonido demasiado grande",
                detail: $"La petición no puede superar {MaxBodyBytes} bytes.");

        CreateSoundRequest? input;
        try
        {
            input = JsonSerializer.Deserialize<CreateSoundRequest>(body, json.Value.SerializerOptions);
        }
        catch (Exception ex) when (ex is JsonException or InvalidOperationException) // InvalidOperation: UTF-16 sin pareja
        {
            input = null;
        }
        if (input is null) return ApiResults.BadRequest("El cuerpo no es un JSON válido.");

        var errors = new ValidationErrors();
        var name = errors.Name("name", input.Name, MaxNameLength);
        if (input.Emoji is not null && !IsSingleVisibleSymbol(input.Emoji))
            errors.Add("emoji", "Debe ser un único emoji o símbolo visible.");
        var (wav, durationMs) = DecodeAudio(input.Audio);
        if (wav is null)
            errors.Add("audio", "El audio debe ser un WAV PCM de 16 bits, mono, a 48000 Hz y de 5 segundos como máximo.");
        if (errors.Any) return errors.ToResult();

        var max = options.Value.MaxPerServer;
        var full = ApiResults.Conflict($"El servidor ya tiene el máximo de {max} sonidos.");
        // Sin bloqueo, solo para no subir en balde; el recuento que manda es el de la transacción.
        if (await db.ServerSounds.CountAsync(s => s.ServerId == serverId, ct) >= max) return full;

        var logger = loggers.CreateLogger("SomosCotorra.Api.Sounds.SoundEndpoints");
        var sound = new ServerSound
        {
            Id = Guid.CreateVersion7(), ServerId = serverId, Name = name, Emoji = input.Emoji, DurationMs = durationMs,
            CreatedById = member!.UserId, CreatedAt = time.GetUtcNow(),
        };
        var key = ServerSound.Key(serverId, sound.Id);
        await storage.PutAsync(key, SoundAudio.ContentType, wav!, ct);

        IResult? rejected = null;
        try
        {
            await using var tx = await db.Database.BeginTransactionAsync(ct);
            // Bloquear la fila del servidor serializa las altas (cuota) y el borrado del servidor (objetos sin encolar).
            await ServerEndpoints.LockServerAsync(db, serverId, ct);
            if (!await db.Servers.AnyAsync(s => s.Id == serverId, ct)) rejected = ApiResults.NotFound("El servidor no existe.");
            else if (await db.ServerSounds.CountAsync(s => s.ServerId == serverId, ct) >= max) rejected = full;
            else
            {
                db.ServerSounds.Add(sound);
                await db.SaveChangesAsync(ct);
                await tx.CommitAsync(ct);
            }
        }
        catch (Exception)
        {
            await DeleteQuietlyAsync(storage, key, serverId, sound.Id, logger);
            throw;
        }

        // Aquí la transacción ya se ha cerrado: la llamada a S3 no retiene el bloqueo de la fila del servidor.
        if (rejected is not null)
        {
            await DeleteQuietlyAsync(storage, key, serverId, sound.Id, logger);
            return rejected;
        }

        await notifier.PublishAsync(serverId, ChatEvents.SoundsChanged, new SoundsChangedEvent(serverId));
        return Results.Created((string?)null, new SoundResponse(sound.Id, sound.Name, sound.Emoji, sound.DurationMs));
    }

    private static async Task<IResult> Delete(
        Guid serverId, Guid soundId, ClaimsPrincipal principal, SomosCotorraDbContext db, RealtimeNotifier notifier,
        TimeProvider time, CancellationToken ct)
    {
        var (_, error) = await ServerAccess.RequireAsync(db, serverId, principal, ServerRole.Admin, ct);
        if (error is not null) return error;

        await using (var tx = await db.Database.BeginTransactionAsync(ct))
        {
            // Primero el servidor, como al borrarlo: en otro orden, los dos borrados se bloquearían entre sí.
            await ServerEndpoints.LockServerAsync(db, serverId, ct);
            if (!await db.Servers.AnyAsync(s => s.Id == serverId, ct)) return ApiResults.NotFound("El servidor no existe.");
            var deleted = await db.ServerSounds.Where(s => s.Id == soundId && s.ServerId == serverId).ExecuteDeleteAsync(ct);
            if (deleted == 0) return ApiResults.NotFound("El sonido no existe.");
            await ObjectDeletionQueue.EnqueueAsync(db, [ServerSound.Key(serverId, soundId)], time.GetUtcNow(), ct);
            await tx.CommitAsync(ct);
        }

        await notifier.PublishAsync(serverId, ChatEvents.SoundsChanged, new SoundsChangedEvent(serverId));
        return Results.NoContent();
    }

    private static async Task<IResult> Audio(
        Guid serverId, Guid soundId, ClaimsPrincipal principal, SomosCotorraDbContext db, IObjectStorage storage,
        IOptions<SoundOptions> options, TimeProvider time, CancellationToken ct)
    {
        var (_, error) = await ServerAccess.RequireAsync(db, serverId, principal, ServerRole.Member, ct);
        if (error is not null) return error;

        if (!await db.ServerSounds.AnyAsync(s => s.Id == soundId && s.ServerId == serverId, ct))
            return ApiResults.NotFound("El sonido no existe.");

        var lifetime = TimeSpan.FromMinutes(options.Value.DownloadUrlMinutes);
        // El nombre del sonido no va en la URL: nombre de archivo fijo.
        var url = storage.CreateDownloadUrl(
            ServerSound.Key(serverId, soundId), SoundAudio.ContentType, "sonido.wav", inline: false, lifetime);
        return Results.Ok(new DownloadResponse(url, time.GetUtcNow().Add(lifetime)));
    }

    private static async Task<IResult> Play(
        Guid serverId, Guid soundId, ClaimsPrincipal principal, SomosCotorraDbContext db, VoiceModerationService voice,
        VoiceState state, IOptions<SoundOptions> options, RealtimeNotifier notifier, CancellationToken ct)
    {
        var (member, error) = await ServerAccess.RequireAsync(db, serverId, principal, ServerRole.Member, ct);
        if (error is not null) return error;

        if (!await db.ServerSounds.AnyAsync(s => s.Id == soundId && s.ServerId == serverId, ct))
            return ApiResults.NotFound("El sonido no existe.");

        // El canal no lo dice el cliente: es donde consta que está. Sin Redis, la petición falla (500), como PUT voice/me.
        var userId = member!.UserId;
        var notInVoice = ApiResults.Conflict("No estás en un canal de voz de este servidor.");
        var channels = await voice.ChannelsOfUserAsync(serverId, userId);
        if (channels.Count == 0) return notInVoice;
        var channelId = channels[0];
        var participants = (await state.GetAsync(channelId)).Participants;
        if (participants.FirstOrDefault(p => p.UserId == userId) is not { } self) return notInVoice;
        if (self.SelfDeaf) return ApiResults.Conflict("No puedes reproducir sonidos mientras estás ensordecido.");
        // Para el silencio de servidor manda la tabla, no la copia de Redis.
        if (await db.VoiceMutes.AnyAsync(m => m.ServerId == serverId && m.UserId == userId, ct))
            return ApiResults.Forbidden("Un moderador te ha silenciado: no puedes reproducir sonidos.");

        // El último de los rechazos: así ninguno de los anteriores gasta el límite del canal.
        var limits = options.Value;
        if (!await state.TryConsumeSoundBudgetAsync(
                channelId, limits.ChannelPlayPermitLimit, TimeSpan.FromSeconds(limits.ChannelPlayWindowSeconds)))
            return Results.Problem(statusCode: StatusCodes.Status429TooManyRequests, title: "Demasiadas peticiones",
                detail: "El canal ha alcanzado el límite de sonidos. Inténtalo en unos segundos.");

        // El envío directo no pasa por los grupos: quien ya no es miembro no lo recibe aunque siga en Redis.
        var inChannel = participants.Select(p => p.UserId).ToList();
        var recipients = await db.Members.AsNoTracking().Where(m => m.ServerId == serverId && inChannel.Contains(m.UserId))
            .Select(m => m.UserId).ToListAsync(ct);
        await notifier.PublishToUsersAsync(recipients, ChatEvents.SoundPlayed, new SoundPlayedEvent(serverId, channelId, soundId, userId));
        return Results.NoContent();
    }

    private static (byte[]? Wav, int DurationMs) DecodeAudio(string? base64)
    {
        if (string.IsNullOrEmpty(base64)) return (null, 0);
        var buffer = new byte[base64.Length / 4 * 3 + 3];
        if (!Convert.TryFromBase64String(base64, buffer, out var length)) return (null, 0);
        var wav = buffer[..length];
        return SoundAudio.DurationMs(wav) is { } duration ? (wav, duration) : (null, 0);
    }

    /// <summary>Un solo grafema (p. ej. un emoji compuesto) que se vea: ni espacios, ni controles, ni marcas sueltas.</summary>
    private static bool IsSingleVisibleSymbol(string value)
    {
        if (value.Length is 0 or > MaxEmojiLength || StringInfo.GetNextTextElementLength(value) != value.Length) return false;
        foreach (var rune in value.EnumerateRunes())
            if (rune == Rune.ReplacementChar) return false; // sustituto sin pareja
        return Rune.GetUnicodeCategory(value.EnumerateRunes().First()) is not (
            UnicodeCategory.Control or UnicodeCategory.Format or UnicodeCategory.Surrogate or UnicodeCategory.PrivateUse
            or UnicodeCategory.SpaceSeparator or UnicodeCategory.LineSeparator or UnicodeCategory.ParagraphSeparator
            or UnicodeCategory.NonSpacingMark or UnicodeCategory.SpacingCombiningMark or UnicodeCategory.EnclosingMark);
    }

    private static async Task DeleteQuietlyAsync(IObjectStorage storage, string key, Guid serverId, Guid soundId, ILogger logger)
    {
        try
        {
            await storage.DeleteAsync(key, CancellationToken.None);
        }
        catch (Exception ex)
        {
            logger.LogWarning(ex, "No se pudo retirar el sonido {SoundId} subido al servidor {ServerId}; queda un objeto huérfano.",
                soundId, serverId);
        }
    }
}
