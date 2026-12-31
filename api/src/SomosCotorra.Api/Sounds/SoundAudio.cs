using System.Buffers.Binary;

namespace SomosCotorra.Api.Sounds;

/// <summary>
/// Único formato admitido: WAV PCM de 16 bits, mono, a 48 000 Hz, con la cabecera canónica de 44 bytes, los datos y nada más.
/// En PCM el tamaño es la duración, así que se comprueba sin decodificar. El cliente genera exactamente este formato: por eso
/// son constantes y no configuración.
/// </summary>
public static class SoundAudio
{
    public const int HeaderBytes = 44;
    public const int SampleRate = 48_000;
    public const int BytesPerMs = SampleRate * 2 / 1000;
    public const int MaxDurationMs = 5_000;
    public const int MaxDataBytes = MaxDurationMs * BytesPerMs;
    public const int MaxWavBytes = HeaderBytes + MaxDataBytes;
    public const string ContentType = "audio/wav";

    /// <summary>Duración en milisegundos (redondeada hacia arriba), o null si el contenido no es un WAV admitido.</summary>
    public static int? DurationMs(ReadOnlySpan<byte> wav)
    {
        var data = wav.Length - HeaderBytes;
        if (data is <= 0 or > MaxDataBytes || data % 2 != 0) return null;

        var valid = wav[..4].SequenceEqual("RIFF"u8)
            && U32(wav, 4) == wav.Length - 8
            && wav[8..16].SequenceEqual("WAVEfmt "u8)
            && U32(wav, 16) == 16                 // tamaño del bloque «fmt »
            && U16(wav, 20) == 1                  // PCM entero
            && U16(wav, 22) == 1                  // mono
            && U32(wav, 24) == SampleRate
            && U32(wav, 28) == SampleRate * 2     // bytes por segundo
            && U16(wav, 32) == 2                  // bytes por muestra
            && U16(wav, 34) == 16                 // bits por muestra
            && wav[36..40].SequenceEqual("data"u8)
            && U32(wav, 40) == data;              // ni menos ni más de lo que hay: no se puede ocultar duración

        return valid ? (data + BytesPerMs - 1) / BytesPerMs : null;
    }

    private static uint U32(ReadOnlySpan<byte> wav, int offset) => BinaryPrimitives.ReadUInt32LittleEndian(wav[offset..]);
    private static ushort U16(ReadOnlySpan<byte> wav, int offset) => BinaryPrimitives.ReadUInt16LittleEndian(wav[offset..]);
}
