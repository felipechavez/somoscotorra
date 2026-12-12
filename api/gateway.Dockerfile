# Contexto de compilación: la carpeta api/. Solo se copia el proyecto del gateway (no la API ni las pruebas).
# Mismas imágenes (y digest) que api/Dockerfile.
FROM mcr.microsoft.com/dotnet/sdk:10.0.405@sha256:aff8e56307cc2389d1b07d60a2d9512402361d445be6e24630e1edf89ae50bcd AS build
WORKDIR /src
COPY src/SomosCotorra.Gateway/SomosCotorra.Gateway.csproj src/SomosCotorra.Gateway/
RUN dotnet restore src/SomosCotorra.Gateway/SomosCotorra.Gateway.csproj
COPY src/SomosCotorra.Gateway/ src/SomosCotorra.Gateway/
RUN dotnet publish src/SomosCotorra.Gateway/SomosCotorra.Gateway.csproj -c Release -o /app --no-restore

FROM mcr.microsoft.com/dotnet/aspnet:10.0.16@sha256:e4f02c02f087efd118ac2d279306df7ef2c686945dd9e42e53a5666564830cd7 AS runtime
WORKDIR /app
COPY --from=build /app .
USER app
ENV ASPNETCORE_HTTP_PORTS=8080
EXPOSE 8080
ENTRYPOINT ["dotnet", "SomosCotorra.Gateway.dll"]
