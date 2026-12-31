using System.Buffers.Binary;
using System.Text;

namespace SomosCotorra.Api.Tests.Support;

/// <summary>WAV ficticios generados en la prueba: un tono en diente de sierra, sin ningún archivo de audio en el repositorio.</summary>
public static class TestSounds
{
    public const int FiveSeconds = 240_000;

    /// <summary>WAV PCM canónico. Los parámetros permiten fabricar variantes no admitidas con una cabecera coherente.</summary>
    public static byte[] Wav(int samples = 4_800, int sampleRate = 48_000, short channels = 1, short bits = 16, short format = 1)
    {
        var blockAlign = (short)(channels * bits / 8);
        var dataBytes = samples * blockAlign;
        var wav = new byte[44 + dataBytes];
        Encoding.ASCII.GetBytes("RIFF").CopyTo(wav, 0);
        U32(wav, 4, (uint)(36 + dataBytes));
        Encoding.ASCII.GetBytes("WAVEfmt ").CopyTo(wav, 8);
        U32(wav, 16, 16);
        U16(wav, 20, format);
        U16(wav, 22, channels);
        U32(wav, 24, (uint)sampleRate);
        U32(wav, 28, (uint)(sampleRate * blockAlign));
        U16(wav, 32, blockAlign);
        U16(wav, 34, bits);
        Encoding.ASCII.GetBytes("data").CopyTo(wav, 36);
        U32(wav, 40, (uint)dataBytes);
        for (var i = 44; i < wav.Length; i++) wav[i] = (byte)(i % 251);
        return wav;
    }

    public static void U32(byte[] wav, int offset, uint value) => BinaryPrimitives.WriteUInt32LittleEndian(wav.AsSpan(offset), value);
    public static void U16(byte[] wav, int offset, short value) => BinaryPrimitives.WriteInt16LittleEndian(wav.AsSpan(offset), value);
}
