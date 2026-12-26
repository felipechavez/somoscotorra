using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace SomosCotorra.Api.Data.Migrations
{
    /// <inheritdoc />
    public partial class IdpPasswordChangedAt : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<DateTimeOffset>(
                name: "IdpPasswordChangedAt",
                table: "AspNetUsers",
                type: "timestamp with time zone",
                nullable: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(
                name: "IdpPasswordChangedAt",
                table: "AspNetUsers");
        }
    }
}
