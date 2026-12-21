using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace SomosCotorra.Api.Data.Migrations
{
    /// <inheritdoc />
    public partial class OidcSessions : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<string>(
                name: "IdpSessionId",
                table: "RefreshTokens",
                type: "character varying(64)",
                maxLength: 64,
                nullable: true);

            migrationBuilder.AddColumn<DateTimeOffset>(
                name: "ReauthenticatedAt",
                table: "RefreshTokens",
                type: "timestamp with time zone",
                nullable: true);

            migrationBuilder.AddColumn<DateTimeOffset>(
                name: "IdpDisabledAt",
                table: "AspNetUsers",
                type: "timestamp with time zone",
                nullable: true);

            migrationBuilder.CreateTable(
                name: "IdpUserDeletions",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    KeycloakUserId = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: false),
                    EnqueuedAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    Attempts = table.Column<int>(type: "integer", nullable: false),
                    NextAttemptAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_IdpUserDeletions", x => x.Id);
                });

            migrationBuilder.CreateIndex(
                name: "IX_IdpUserDeletions_NextAttemptAt",
                table: "IdpUserDeletions",
                column: "NextAttemptAt");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "IdpUserDeletions");

            migrationBuilder.DropColumn(
                name: "IdpSessionId",
                table: "RefreshTokens");

            migrationBuilder.DropColumn(
                name: "ReauthenticatedAt",
                table: "RefreshTokens");

            migrationBuilder.DropColumn(
                name: "IdpDisabledAt",
                table: "AspNetUsers");
        }
    }
}
