package app.fiftybar.divecurrent.ui.components

// Written by `npm run badge-icons` from lib/badge-icons.ts. Do not edit: change that file and run it again.

private const val ROUND =
  "M2.5 24a21.5 21.5 0 1 0 43 0a21.5 21.5 0 1 0 -43 0Z"
private const val HEXAGON =
  "M21.21 2.61Q24.00 1.00 26.79 2.61L41.13 10.89Q43.92 12.50 43.92 15.72L43.92 32.28Q43.92 35.50 41.13 37.11L26.79 45.39Q24.00 47.00 21.21 45.39L6.87 37.11Q4.08 35.50 4.08 32.28L4.08 15.72Q4.08 12.50 6.87 10.89Z"
private const val SCALLOP =
  "M24.00 2.85Q28.70 0.39 32.09 4.46Q37.38 3.98 38.96 9.04Q44.02 10.62 43.54 15.91Q47.61 19.30 45.15 24.00Q47.61 28.70 43.54 32.09Q44.02 37.38 38.96 38.96Q37.38 44.02 32.09 43.54Q28.70 47.61 24.00 45.15Q19.30 47.61 15.91 43.54Q10.62 44.02 9.04 38.96Q3.98 37.38 4.46 32.09Q0.39 28.70 2.85 24.00Q0.39 19.30 4.46 15.91Q3.98 10.62 9.04 9.04Q10.62 3.98 15.91 4.46Q19.30 0.39 24.00 2.85Z"

internal val BADGE_ART: Map<String, BadgeArt> =
  mapOf(
    // First report
    "first-report" to
      BadgeArt(
        ROUND,
        0xFF17807C,
        0xFF07393F,
        0xFF5EF0D6,
        listOf(
          BadgeShape(0xFFEAFFFA, "M24 10c4.6 5.8 7 9.4 7 12.6a7 7 0 0 1 -14 0C17 19.4 19.4 15.8 24 10Z"),
          BadgeShape(0xFF7FE3D2, "M20.4 22.6a3.7 3.7 0 0 0 2.8 3.6", 1.8f),
          BadgeShape(0xFF7FE3D2, "M14 34q2.5 -3 5 0t5 0q2.5 -3 5 0t5 0", 2.2f),
          BadgeShape(0xFF7FE3D2, "M19 38.5q2.5 -2.4 5 0t5 0", 1.8f),
        ),
      ),
    // Regular
    "reports-10" to
      BadgeArt(
        HEXAGON,
        0xFF17807C,
        0xFF07393F,
        0xFF5EF0D6,
        listOf(
          BadgeShape(0xFF7FE3D2, "M9.5 20.5h4M34.5 20.5h4", 2.4f),
          BadgeShape(0xFFEAFFFA, "M16 14h16a4 4 0 0 1 4 4v6a6 6 0 0 1 -6 6h-1.6a3 3 0 0 1 -2.6 -1.5l-0.7 -1.2a1.25 1.25 0 0 0 -2.2 0l-0.7 1.2a3 3 0 0 1 -2.6 1.5H18a6 6 0 0 1 -6 -6v-6a4 4 0 0 1 4 -4Z"),
          BadgeShape(0xFF063138, "M17 17h14a2 2 0 0 1 2 2v4.5a3.5 3.5 0 0 1 -3.5 3.5h-0.7c-0.7 0 -1.2 -0.4 -1.6 -1a3.75 3.75 0 0 0 -6.4 0c-0.4 0.6 -0.9 1 -1.6 1h-0.7a3.5 3.5 0 0 1 -3.5 -3.5V19a2 2 0 0 1 2 -2Z"),
          BadgeShape(0xFF7FE3D2, "M18.5 22.5l3 -3M27.5 22.5l3 -3", 1.8f),
          BadgeShape(0xFF7FE3D2, "M14 35.5q2.5 -3 5 0t5 0q2.5 -3 5 0t5 0", 2.2f),
        ),
      ),
    // Current keeper
    "reports-50" to
      BadgeArt(
        SCALLOP,
        0xFF17807C,
        0xFF07393F,
        0xFF5EF0D6,
        listOf(
          BadgeShape(0xFFFFC46B, "M13 15.5l5.6 4.5L24 11.5l5.4 8.5 5.6 -4.5 -2.4 12.5H15.4Z"),
          BadgeShape(0xFFFFC46B, "M11.3 14.5a1.7 1.7 0 1 0 3.4 0a1.7 1.7 0 1 0 -3.4 0Z"),
          BadgeShape(0xFFFFC46B, "M22.1 10.8a1.9 1.9 0 1 0 3.8 0a1.9 1.9 0 1 0 -3.8 0Z"),
          BadgeShape(0xFFFFC46B, "M33.3 14.5a1.7 1.7 0 1 0 3.4 0a1.7 1.7 0 1 0 -3.4 0Z"),
          BadgeShape(0xFF063138, "M22.3 23.5a1.7 1.7 0 1 0 3.4 0a1.7 1.7 0 1 0 -3.4 0Z"),
          BadgeShape(0xFF063138, "M17.7 24.3a1.1 1.1 0 1 0 2.2 0a1.1 1.1 0 1 0 -2.2 0Z"),
          BadgeShape(0xFF063138, "M28.099999999999998 24.3a1.1 1.1 0 1 0 2.2 0a1.1 1.1 0 1 0 -2.2 0Z"),
          BadgeShape(0xFFEAFFFA, "M14 33q2.5 -3 5 0t5 0q2.5 -3 5 0t5 0", 2.4f),
          BadgeShape(0xFF7FE3D2, "M19 37.8q2.5 -2.6 5 0t5 0", 2f),
        ),
      ),
    // Explorer
    "sites-5" to
      BadgeArt(
        HEXAGON,
        0xFF2168AE,
        0xFF0B2A55,
        0xFF7CC4FF,
        listOf(
          BadgeShape(0xFFEEF7FF, "M11.5 24a12.5 12.5 0 1 0 25 0a12.5 12.5 0 1 0 -25 0Z"),
          BadgeShape(0xFF09244A, "M14 24a10 10 0 1 0 20 0a10 10 0 1 0 -20 0Z"),
          BadgeShape(0xFF93C9F7, "M24 15.5v1.6M24 30.9v1.6M15.5 24h1.6M30.9 24h1.6", 1.6f),
          BadgeShape(0xFFFFC46B, "M29.8 18.2L26.2 26.2 21.8 21.8Z"),
          BadgeShape(0xFFEEF7FF, "M18.2 29.8L21.8 21.8 26.2 26.2Z"),
          BadgeShape(0xFF09244A, "M22.7 24a1.3 1.3 0 1 0 2.6 0a1.3 1.3 0 1 0 -2.6 0Z"),
        ),
      ),
    // Wanderer
    "sites-15" to
      BadgeArt(
        SCALLOP,
        0xFF2168AE,
        0xFF0B2A55,
        0xFF7CC4FF,
        listOf(
          BadgeShape(0xFFEEF7FF, "M24 29.5c0.3 3.4 -0.7 5.4 0.6 8.7", 1.5f),
          BadgeShape(0xFFEEF7FF, "M21.6 15.2c-0.6 -1.5 -0.7 -2.7 -0.3 -4 1 0.8 1.5 1.8 1.7 3.1h2c0.2 -1.3 0.7 -2.3 1.7 -3.1 0.4 1.3 0.3 2.5 -0.3 4 4.8 1.4 9.3 4.6 12.6 10.3 -4.7 -1.4 -8 -0.9 -10.6 1.6 -1.3 1.3 -2.6 3 -4.4 3s-3.1 -1.7 -4.4 -3c-2.6 -2.5 -5.9 -3 -10.6 -1.6 3.3 -5.7 7.8 -8.9 12.6 -10.3Z"),
          BadgeShape(0xFF93C9F7, "M21.5 21.5l1 3.5M26.5 21.5l-1 3.5", 1.4f),
          BadgeShape(0xFF93C9F7, "M15.5 21.5c1.8 -1.9 3.3 -2.9 5 -3.6 -0.7 1.8 -2.3 3.1 -5 3.6ZM32.5 21.5c-1.8 -1.9 -3.3 -2.9 -5 -3.6 0.7 1.8 2.3 3.1 5 3.6Z"),
          BadgeShape(0xFFFFC46B, "M32.1 33.5a1.4 1.4 0 1 0 2.8 0a1.4 1.4 0 1 0 -2.8 0Z"),
          BadgeShape(0xFF93C9F7, "M13.9 33a1.1 1.1 0 1 0 2.2 0a1.1 1.1 0 1 0 -2.2 0Z"),
          BadgeShape(0xFF93C9F7, "M16.7 36.5a0.8 0.8 0 1 0 1.6 0a0.8 0.8 0 1 0 -1.6 0Z"),
        ),
      ),
    // Atoll hopper
    "atolls-3" to
      BadgeArt(
        HEXAGON,
        0xFF2168AE,
        0xFF0B2A55,
        0xFF7CC4FF,
        listOf(
          BadgeShape(0xFFEEF7FF, "M20.7 12.8a5.6 5.6 0 1 0 6.6 0", 2.6f),
          BadgeShape(0xFFEEF7FF, "M12.8 32.3a5.4 5.4 0 1 0 4.6 -7.2", 2.6f),
          BadgeShape(0xFFEEF7FF, "M27 29.5a5.4 5.4 0 1 0 5.6 -4.4", 2.6f),
          BadgeShape(0xFFFFC46B, "M22.1 17.3a1.9 1.9 0 1 0 3.8 0a1.9 1.9 0 1 0 -3.8 0Z"),
          BadgeShape(0xFFFFC46B, "M15.899999999999999 30.6a1.8 1.8 0 1 0 3.6 0a1.8 1.8 0 1 0 -3.6 0Z"),
          BadgeShape(0xFFFFC46B, "M30.599999999999998 30.6a1.8 1.8 0 1 0 3.6 0a1.8 1.8 0 1 0 -3.6 0Z"),
        ),
      ),
    // Pathfinder
    "pathfinder" to
      BadgeArt(
        ROUND,
        0xFF2168AE,
        0xFF0B2A55,
        0xFF7CC4FF,
        listOf(
          BadgeShape(0xFF93C9F7, "M11 34.5c2 -3.8 4.3 -4.7 6.6 -3.4 1.6 -3.3 5.2 -3.9 7.2 -1.2 2.8 -2 5.6 -0.9 6.7 1.5 2.4 -0.7 4.3 0.4 5.5 3.1 -6.5 6.5 -19.5 6.5 -26 0Z"),
          BadgeShape(0xFFEEF7FF, "M18.5 32V11", 2f),
          BadgeShape(0xFFFFC46B, "M19.5 11.5h14v10.5h-14Z"),
          BadgeShape(0xFFEEF7FF, "M19.5 11.5h3.6l10.4 7.7v2.8h-3.6l-10.4 -7.7Z"),
        ),
      ),
    // On the spot
    "fresh-10" to
      BadgeArt(
        HEXAGON,
        0xFFB06A1D,
        0xFF4D2708,
        0xFFFFCF7D,
        listOf(
          BadgeShape(0xFFFFD591, "M21.5 9.5h5v4h-5Z"),
          BadgeShape(0xFFFFD591, "M33 15.5l1.7 -1.7", 2.4f),
          BadgeShape(0xFFFFF6E3, "M12.5 25.5a11.5 11.5 0 1 0 23 0a11.5 11.5 0 1 0 -23 0Z"),
          BadgeShape(0xFF43210A, "M15 25.5a9 9 0 1 0 18 0a9 9 0 1 0 -18 0Z"),
          BadgeShape(0xFF62E6D0, "M15.1 27q2.225 -2.4 4.45 0t4.45 0t4.45 0t4.45 0a9 9 0 0 1 -17.8 0Z"),
          BadgeShape(0xFFFFF6E3, "M24 25.5V19.5M24 25.5l3.6 -2.2", 2f),
          BadgeShape(0xFFFFF6E3, "M22.5 25.5a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0 -3 0Z"),
        ),
      ),
    // Three-day run
    "streak-3" to
      BadgeArt(
        ROUND,
        0xFFB06A1D,
        0xFF4D2708,
        0xFFFFCF7D,
        listOf(
          BadgeShape(0xFFFFF6E3, "M25.5 15c-2.2 -3.4 -6.6 -3.6 -9 -0.6l-3.4 -2.6c0.7 2.2 0.7 4.2 0 6.4l3.4 -2.6c2.4 3 6.8 2.8 9 -0.6Z"),
          BadgeShape(0xFF62E6D0, "M32 24c-2.2 -3.4 -6.6 -3.6 -9 -0.6l-3.4 -2.6c0.7 2.2 0.7 4.2 0 6.4l3.4 -2.6c2.4 3 6.8 2.8 9 -0.6Z"),
          BadgeShape(0xFFFFF6E3, "M25.5 33c-2.2 -3.4 -6.6 -3.6 -9 -0.6l-3.4 -2.6c0.7 2.2 0.7 4.2 0 6.4l3.4 -2.6c2.4 3 6.8 2.8 9 -0.6Z"),
          BadgeShape(0xFF43210A, "M21.9 14.4a0.8 0.8 0 1 0 1.6 0a0.8 0.8 0 1 0 -1.6 0Z"),
          BadgeShape(0xFF43210A, "M28.4 23.4a0.8 0.8 0 1 0 1.6 0a0.8 0.8 0 1 0 -1.6 0Z"),
          BadgeShape(0xFF43210A, "M21.9 32.4a0.8 0.8 0 1 0 1.6 0a0.8 0.8 0 1 0 -1.6 0Z"),
          BadgeShape(0xFFFFD591, "M30.8 14a1.2 1.2 0 1 0 2.4 0a1.2 1.2 0 1 0 -2.4 0Z"),
          BadgeShape(0xFFFFD591, "M14 24.5a1 1 0 1 0 2 0a1 1 0 1 0 -2 0Z"),
          BadgeShape(0xFFFFD591, "M30.8 32.5a1.2 1.2 0 1 0 2.4 0a1.2 1.2 0 1 0 -2.4 0Z"),
        ),
      ),
    // Week aboard
    "streak-7" to
      BadgeArt(
        SCALLOP,
        0xFFB06A1D,
        0xFF4D2708,
        0xFFFFCF7D,
        listOf(
          BadgeShape(0xFF62E6D0, "M28.9 15.5a3.6 3.6 0 1 0 7.2 0a3.6 3.6 0 1 0 -7.2 0Z"),
          BadgeShape(0xFFFFD591, "M23.5 29V10.5", 1.6f),
          BadgeShape(0xFFFFF6E3, "M22.3 11.5C17.8 15.2 15 20 14.3 25.5h8ZM24.9 13.5c3.6 3 5.7 7 6.1 12h-6.1Z"),
          BadgeShape(0xFFFFD591, "M10.5 24.5c0.9 2.6 2.1 3.7 4.3 3.7h22.7c-1.2 3.9 -3.6 5.8 -7.2 5.8H17.5c-4 0 -6.4 -3.4 -7 -9.5Z"),
          BadgeShape(0xFFFFF6E3, "M14 37.3q2.5 -2.6 5 0t5 0t5 0t5 0", 2f),
        ),
      ),
    // Site scout
    "site-scout" to
      BadgeArt(
        ROUND,
        0xFFBF4A58,
        0xFF561626,
        0xFFFFA89A,
        listOf(
          BadgeShape(0xFFFFBCB0, "M21.5 27.5L17.5 37M24 26.5l4.5 10.5", 2.2f),
          BadgeShape(0xFFFFF1EE, "M29.6 11.3l6.1 9.1 -4.6 3.1 -6.1 -9.1Z"),
          BadgeShape(0xFFFFBCB0, "M24 15.5l5.4 8 -6.3 4.2 -4.7 -7Z"),
          BadgeShape(0xFFFFF1EE, "M17.5 21.4l4.2 6.3 -5.3 3.5 -3.5 -5.2Z"),
          BadgeShape(0xFF62E6D0, "M38 9.5l0.8 2.2 2.2 0.8 -2.2 0.8 -0.8 2.2 -0.8 -2.2 -2.2 -0.8 2.2 -0.8Z"),
        ),
      ),
    // Reef critic
    "ratings-10" to
      BadgeArt(
        HEXAGON,
        0xFF6A4FC0,
        0xFF2A1B5E,
        0xFFC1AEFF,
        listOf(
          BadgeShape(0xFFFFC46B, "M24.00 9.00L25.32 12.18L28.76 12.45L26.14 14.70L26.94 18.05L24.00 16.25L21.06 18.05L21.86 14.70L19.24 12.45L22.68 12.18Z"),
          BadgeShape(0xFFF6F2FF, "M24 37c0 -4 -0.6 -6 -2.5 -8.5s-2 -4.5 -1.5 -7M24 36c0.5 -4 3.5 -5 5 -8s1.5 -4.5 1 -6.5", 3f),
          BadgeShape(0xFFF6F2FF, "M21 28c-3.5 -0.5 -5.5 -2 -6.5 -5M16.8 26.5c-2 0.8 -3.8 0.6 -5 -0.5M29 28.3c3 0.5 5 -0.8 6 -3.3M24.3 30.5c1 -2.5 0.9 -4.5 0.2 -6.5", 2.3f),
          BadgeShape(0xFFFFC46B, "M37 21.5a1 1 0 1 0 2 0a1 1 0 1 0 -2 0Z"),
          BadgeShape(0xFFFFC46B, "M9.5 21a1 1 0 1 0 2 0a1 1 0 1 0 -2 0Z"),
          BadgeShape(0xFFC5B5FA, "M16 37.5h16", 2.4f),
        ),
      ),
    // First words
    "first-edit" to
      BadgeArt(
        ROUND,
        0xFF6A4FC0,
        0xFF2A1B5E,
        0xFFC1AEFF,
        listOf(
          BadgeShape(0xFFC5B5FA, "M31.2 10.3l5.5 5.5 -3 3 -5.5 -5.5Z"),
          BadgeShape(0xFFF6F2FF, "M27.2 14.3l5.5 5.5L20.5 32l-5.5 -5.5Z"),
          BadgeShape(0xFFFFC46B, "M14.1 27.4l5.5 5.5 -7.1 1.6Z"),
          BadgeShape(0xFF241652, "M13.1 31.7l2.3 2.1 -2.9 0.7Z"),
          BadgeShape(0xFFC5B5FA, "M29.9 17.1L17.7 29.3", 1.4f),
          BadgeShape(0xFFC5B5FA, "M22 36.5q2.3 -2.4 4.6 0t4.6 0", 2.2f),
        ),
      ),
    // Site scribe
    "edits-5" to
      BadgeArt(
        HEXAGON,
        0xFF6A4FC0,
        0xFF2A1B5E,
        0xFFC1AEFF,
        listOf(
          BadgeShape(0xFFF6F2FF, "M15.5 12h17a3 3 0 0 1 3 3v1.5h-5V33a3.5 3.5 0 0 1 -3.5 3.5H15.5Z"),
          BadgeShape(0xFFC5B5FA, "M15.5 12a3 3 0 0 0 -3 3v1.5h6V15a3 3 0 0 0 -3 -3ZM12.5 33h15.5a3.5 3.5 0 0 1 -3.5 3.5h-8.5a3.5 3.5 0 0 1 -3.5 -3.5Z"),
          BadgeShape(0xFF241652, "M21 18h6.5M21 22h6.5M21 26h4", 1.7f),
          BadgeShape(0xFFFFC46B, "M27.5 30a4 4 0 1 0 8 0a4 4 0 1 0 -8 0Z"),
          BadgeShape(0xFF241652, "M31.50 27.80L32.08 29.20L33.59 29.32L32.44 30.31L32.79 31.78L31.50 30.99L30.21 31.78L30.56 30.31L29.41 29.32L30.92 29.20Z"),
        ),
      ),
    // Site librarian
    "edits-25" to
      BadgeArt(
        SCALLOP,
        0xFF6A4FC0,
        0xFF2A1B5E,
        0xFFC1AEFF,
        listOf(
          BadgeShape(0xFFC5B5FA, "M10.5 15.5h27V35h-27Z"),
          BadgeShape(0xFFF6F2FF, "M24 16.5c-3 -2.4 -7 -3.2 -11.5 -2.7v18c4.5 -0.5 8.5 0.3 11.5 2.7ZM24 16.5c3 -2.4 7 -3.2 11.5 -2.7v18c-4.5 -0.5 -8.5 0.3 -11.5 2.7Z"),
          BadgeShape(0xFF241652, "M24 16.5V34", 1.4f),
          BadgeShape(0xFF241652, "M15 19q3 -0.2 6 1.2M15 23q3 -0.2 6 1.2M27 28.4q3 -1.4 6 -1.2", 1.6f),
          BadgeShape(0xFFFFC46B, "M28.5 13.8l4 -0.2v12l-2 -1.8 -2 2Z"),
        ),
      ),
    // Pin fixer
    "pins-3" to
      BadgeArt(
        HEXAGON,
        0xFFBF4A58,
        0xFF561626,
        0xFFFFA89A,
        listOf(
          BadgeShape(0xFF4B1220, "M16.5 36a7.5 2.3 0 1 0 15 0a7.5 2.3 0 1 0 -15 0Z"),
          BadgeShape(0xFFFFF1EE, "M24 9.5a10 10 0 0 1 10 10c0 6.3 -5.4 11 -10 16.5 -4.6 -5.5 -10 -10.2 -10 -16.5a10 10 0 0 1 10 -10Z"),
          BadgeShape(0xFF62E6D0, "M17.5 19.5a6.5 6.5 0 1 0 13 0a6.5 6.5 0 1 0 -13 0Z"),
          BadgeShape(0xFF4B1220, "M20.9 19.7l2.2 2.3 4.2 -4.6", 2.3f),
        ),
      ),
    // Mapmaker
    "sites-added-3" to
      BadgeArt(
        HEXAGON,
        0xFFBF4A58,
        0xFF561626,
        0xFFFFA89A,
        listOf(
          BadgeShape(0xFFFFF1EE, "M11.5 15.5l8.3 -3v20.5l-8.3 3ZM28.2 15.5l8.3 -3v20.5l-8.3 3Z"),
          BadgeShape(0xFFFFBCB0, "M19.8 12.5l8.4 3v20.5l-8.4 -3Z"),
          BadgeShape(0xFF4B1220, "M14.5 30.5l1.5 -1.9M18 26.5l2.2 -1.5M23 23.9l2.4 -0.3", 1.6f),
          BadgeShape(0xFF4B1220, "M30.3 18.7l4 4M34.3 18.7l-4 4", 2.3f),
          BadgeShape(0xFF62E6D0, "M13 20.3a1.8 1.8 0 1 0 3.6 0a1.8 1.8 0 1 0 -3.6 0Z"),
        ),
      ),
    // Reef photographer
    "photos-5" to
      BadgeArt(
        HEXAGON,
        0xFFBF4A58,
        0xFF561626,
        0xFFFFA89A,
        listOf(
          BadgeShape(0xFFFFBCB0, "M18.5 13.5h8l1.8 3.5H16.7Z"),
          BadgeShape(0xFFFFF1EE, "M13.5 16.5h21a2.5 2.5 0 0 1 2.5 2.5v12.5a2.5 2.5 0 0 1 -2.5 2.5h-21a2.5 2.5 0 0 1 -2.5 -2.5V19a2.5 2.5 0 0 1 2.5 -2.5Z"),
          BadgeShape(0xFF4B1220, "M16.4 25.3a6.6 6.6 0 1 0 13.2 0a6.6 6.6 0 1 0 -13.2 0Z"),
          BadgeShape(0xFF62E6D0, "M18.6 25.3a4.4 4.4 0 1 0 8.8 0a4.4 4.4 0 1 0 -8.8 0Z"),
          BadgeShape(0xFFFFF1EE, "M20.7 25a2.4 2.4 0 0 1 2.1 -2.2", 1.5f),
          BadgeShape(0xFF4B1220, "M31.7 20.3a1.3 1.3 0 1 0 2.6 0a1.3 1.3 0 1 0 -2.6 0Z"),
          BadgeShape(0xFFFFBCB0, "M31.2 12a1.3 1.3 0 1 0 2.6 0a1.3 1.3 0 1 0 -2.6 0Z"),
          BadgeShape(0xFFFFBCB0, "M30 8.6a0.8 0.8 0 1 0 1.6 0a0.8 0.8 0 1 0 -1.6 0Z"),
        ),
      ),
    // Storyteller
    "reviews-10" to
      BadgeArt(
        SCALLOP,
        0xFF6A4FC0,
        0xFF2A1B5E,
        0xFFC1AEFF,
        listOf(
          BadgeShape(0xFFFFC46B, "M31.2 10.5l3.8 3.8 -2.6 2.6 -3.8 -3.8Z"),
          BadgeShape(0xFFF6F2FF, "M28.2 13.5l3.8 3.8 -2.2 2.2c1.1 2.7 0.5 5.3 -1.7 7.5l-5.8 5.8a4 4 0 0 1 -5.7 0l-3.9 -3.9a4 4 0 0 1 0 -5.7l5.8 -5.8c2.2 -2.2 4.8 -2.8 7.5 -1.7Z"),
          BadgeShape(0xFF241652, "M25.3 18.3c-1.8 -0.5 -3.3 -0.1 -4.7 1.3l-5.8 5.8a2 2 0 0 0 0 2.7l3.1 3.1a2 2 0 0 0 2.7 0l5.8 -5.8c1.4 -1.4 1.8 -2.9 1.3 -4.7Z"),
          BadgeShape(0xFFF6F2FF, "M21.8 20.8l3.9 3.9 -5.6 5.6 -3.9 -3.9Z"),
          BadgeShape(0xFF241652, "M21 23.5l2 2M18.8 25.7l2 2", 1.2f),
          BadgeShape(0xFFC5B5FA, "M13 37q2.5 -2.6 5 0t5 0t5 0t5 0", 2.2f),
        ),
      ),
  )
