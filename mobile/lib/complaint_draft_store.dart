import 'package:shared_preferences/shared_preferences.dart';

class ComplaintDraftStore {
  ComplaintDraftStore({Future<SharedPreferences>? preferences})
      : _preferences = preferences ?? SharedPreferences.getInstance();

  final Future<SharedPreferences> _preferences;

  static String keyFor(String caseId) => 'zenom:complaint:$caseId';

  Future<String> load(String caseId) async {
    if (caseId.isEmpty) return '';
    return (await _preferences).getString(keyFor(caseId)) ?? '';
  }

  Future<void> save(String caseId, String statement) async {
    if (caseId.isEmpty) return;
    final preferences = await _preferences;
    if (statement.isEmpty) {
      await preferences.remove(keyFor(caseId));
    } else {
      await preferences.setString(keyFor(caseId), statement);
    }
  }
}
