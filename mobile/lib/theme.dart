import 'package:flutter/material.dart';

class ZenomColors {
  static const ivory = Color(0xFFF7F7F2);
  static const surface = Color(0xFFFFFFFF);
  static const surfaceSoft = Color(0xFFF1F3EE);
  static const surfaceSage = Color(0xFFEAF1EB);
  static const ink = Color(0xFF202620);
  static const inkSecondary = Color(0xFF434B43);
  static const muted = Color(0xFF737B72);
  static const mutedLight = Color(0xFF92988F);
  static const line = Color(0xFFE4E7DF);
  static const lineStrong = Color(0xFFD6DBD1);
  static const accent = Color(0xFF426B58);
  static const accentDark = Color(0xFF2F5141);
  static const accentSoft = Color(0xFFE9F0E9);
  static const amber = Color(0xFF956C29);
  static const amberSoft = Color(0xFFF8F0DC);
  static const red = Color(0xFF98554E);
  static const redSoft = Color(0xFFF7EAE7);
  static const green = Color(0xFF477456);
}

class ZenomTheme {
  static ThemeData light() {
    final scheme = ColorScheme.fromSeed(
      seedColor: ZenomColors.accent,
      brightness: Brightness.light,
      surface: ZenomColors.surface,
    ).copyWith(
      primary: ZenomColors.accent,
      onPrimary: Colors.white,
      secondary: ZenomColors.accentDark,
      surface: ZenomColors.surface,
      onSurface: ZenomColors.ink,
      outline: ZenomColors.lineStrong,
      error: ZenomColors.red,
    );
    return ThemeData(
      useMaterial3: true,
      colorScheme: scheme,
      scaffoldBackgroundColor: ZenomColors.ivory,
      fontFamily: 'Inter',
      appBarTheme: const AppBarTheme(
        backgroundColor: ZenomColors.ivory,
        foregroundColor: ZenomColors.ink,
        elevation: 0,
        centerTitle: false,
        surfaceTintColor: Colors.transparent,
      ),
      cardTheme: CardThemeData(
        color: ZenomColors.surface,
        elevation: 0,
        margin: EdgeInsets.zero,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(13),
          side: const BorderSide(color: ZenomColors.line),
        ),
      ),
      dividerTheme: const DividerThemeData(
          color: ZenomColors.line, thickness: 1, space: 1),
      inputDecorationTheme: InputDecorationTheme(
        filled: true,
        fillColor: ZenomColors.surface,
        contentPadding:
            const EdgeInsets.symmetric(horizontal: 12, vertical: 11),
        border: OutlineInputBorder(
          borderRadius: BorderRadius.circular(8),
          borderSide: const BorderSide(color: ZenomColors.lineStrong),
        ),
        enabledBorder: OutlineInputBorder(
          borderRadius: BorderRadius.circular(8),
          borderSide: const BorderSide(color: ZenomColors.lineStrong),
        ),
        focusedBorder: OutlineInputBorder(
          borderRadius: BorderRadius.circular(8),
          borderSide: const BorderSide(color: ZenomColors.accent, width: 1.4),
        ),
        errorBorder: OutlineInputBorder(
          borderRadius: BorderRadius.circular(8),
          borderSide: const BorderSide(color: ZenomColors.red),
        ),
        hintStyle: const TextStyle(color: ZenomColors.mutedLight, fontSize: 13),
        labelStyle: const TextStyle(
            color: ZenomColors.inkSecondary,
            fontSize: 12,
            fontWeight: FontWeight.w600),
      ),
      elevatedButtonTheme: ElevatedButtonThemeData(
        style: ElevatedButton.styleFrom(
          backgroundColor: ZenomColors.accent,
          foregroundColor: Colors.white,
          minimumSize: const Size(0, 42),
          padding: const EdgeInsets.symmetric(horizontal: 15, vertical: 10),
          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(8)),
          textStyle: const TextStyle(fontSize: 12, fontWeight: FontWeight.w700),
        ),
      ),
      outlinedButtonTheme: OutlinedButtonThemeData(
        style: OutlinedButton.styleFrom(
          foregroundColor: ZenomColors.inkSecondary,
          minimumSize: const Size(0, 42),
          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
          side: const BorderSide(color: ZenomColors.lineStrong),
          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(8)),
          textStyle: const TextStyle(fontSize: 12, fontWeight: FontWeight.w600),
        ),
      ),
      textButtonTheme: TextButtonThemeData(
        style: TextButton.styleFrom(
          foregroundColor: ZenomColors.accent,
          padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 5),
          textStyle: const TextStyle(fontSize: 12, fontWeight: FontWeight.w700),
        ),
      ),
      navigationBarTheme: NavigationBarThemeData(
        backgroundColor: ZenomColors.surface,
        indicatorColor: ZenomColors.accentSoft,
        labelTextStyle: WidgetStateProperty.resolveWith(
          (states) => TextStyle(
            fontSize: 10,
            fontWeight: states.contains(WidgetState.selected)
                ? FontWeight.w700
                : FontWeight.w500,
            color: states.contains(WidgetState.selected)
                ? ZenomColors.accentDark
                : ZenomColors.muted,
          ),
        ),
      ),
      snackBarTheme: SnackBarThemeData(
        backgroundColor: ZenomColors.ink,
        contentTextStyle: const TextStyle(color: Colors.white, fontSize: 12),
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(8)),
        behavior: SnackBarBehavior.floating,
      ),
    );
  }
}
