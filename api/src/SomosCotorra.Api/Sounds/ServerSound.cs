namespace SomosCotorra.Api.Sounds;

/// <summary>Sonido del panel de un servidor. El audio está en S3; la clave se calcula a partir de los IDs y no se guarda.</summary>
public sealed class ServerSound
{
    public Guid Id { get; set; }
    public Guid ServerId { get; set; }
    public string Name { get; set; } = string.Empty;
    public string? Emoji { get; set; }
    public int DurationMs { get; set; }
    public Guid CreatedById { get; set; }
    public DateTimeOffset CreatedAt { get; set; }

    public static string Key(Guid serverId, Guid soundId) => $"sounds/{serverId:N}/{soundId:N}";
}
