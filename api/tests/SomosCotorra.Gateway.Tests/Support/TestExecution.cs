[assembly: ParallelLimiter<SomosCotorra.Gateway.Tests.Support.ProcessorCountLimit>]

namespace SomosCotorra.Gateway.Tests.Support;

/// <summary>Tantas pruebas a la vez como núcleos, como en las pruebas de la API.</summary>
public sealed class ProcessorCountLimit : TUnit.Core.Interfaces.IParallelLimit
{
    public int Limit { get; } = Environment.ProcessorCount;
}
