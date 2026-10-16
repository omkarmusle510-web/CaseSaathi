#import "GeneratedPluginRegistrant.h"

// Flutter regenerates this file when plugin metadata is resolved. The
// conditional registrations keep this checked-in project usable before that
// generation step while allowing the native plugins to register when their
// pods are present.
#if __has_include(<file_picker/FilePickerPlugin.h>)
#import <file_picker/FilePickerPlugin.h>
#define ZENOM_HAS_FILE_PICKER 1
#endif
#if __has_include(<url_launcher_ios/URLLauncherPlugin.h>)
#import <url_launcher_ios/URLLauncherPlugin.h>
#define ZENOM_HAS_URL_LAUNCHER 1
#endif
#if __has_include(<flutter_secure_storage/FlutterSecureStoragePlugin.h>)
#import <flutter_secure_storage/FlutterSecureStoragePlugin.h>
#define ZENOM_HAS_SECURE_STORAGE 1
#endif
#if __has_include(<shared_preferences_foundation/SharedPreferencesPlugin.h>)
#import <shared_preferences_foundation/SharedPreferencesPlugin.h>
#define ZENOM_HAS_SHARED_PREFERENCES 1
#endif

@implementation GeneratedPluginRegistrant

+ (void)registerWithRegistry:(NSObject<FlutterPluginRegistry>*)registry {
#if ZENOM_HAS_FILE_PICKER
  [FilePickerPlugin registerWithRegistrar:[registry registrarForPlugin:@"FilePickerPlugin"]];
#endif
#if ZENOM_HAS_URL_LAUNCHER
  [URLLauncherPlugin registerWithRegistrar:[registry registrarForPlugin:@"URLLauncherPlugin"]];
#endif
#if ZENOM_HAS_SECURE_STORAGE
  [FlutterSecureStoragePlugin registerWithRegistrar:[registry registrarForPlugin:@"FlutterSecureStoragePlugin"]];
#endif
#if ZENOM_HAS_SHARED_PREFERENCES
  [SharedPreferencesPlugin registerWithRegistrar:[registry registrarForPlugin:@"SharedPreferencesPlugin"]];
#endif
}

@end
