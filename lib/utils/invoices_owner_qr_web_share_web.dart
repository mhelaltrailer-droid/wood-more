import 'dart:js_interop';
import 'dart:js_interop_unsafe';
import 'dart:typed_data';

import 'invoices_owner_qr_share_print.dart' show InvoiceQrWebShareOutcome;

@JS('window.navigator')
external _JSNavigator get _navigator;

@JS('File')
extension type _JSFile._(JSObject _) implements JSObject {
  external factory _JSFile(
    JSArray<JSAny?> parts,
    String name,
    JSObject options,
  );
}

extension type _JSNavigator._(JSObject _) implements JSObject {
  external JSPromise<JSAny?> share(JSObject data);
}

JSObject _obj(Map<String, Object?> values) {
  final o = JSObject();
  values.forEach((k, v) {
    o.setProperty(k.toJS, v.jsify());
  });
  return o;
}

bool _canShare(JSObject data) {
  try {
    if (!_navigator.has('share')) return false;
    if (!_navigator.has('canShare')) return true;
    final r = _navigator.callMethod<JSAny?>('canShare'.toJS, data);
    return r?.dartify() == true;
  } catch (_) {
    return false;
  }
}

Future<InvoiceQrWebShareOutcome> _share(JSObject data) async {
  try {
    await _navigator.share(data).toDart;
    return InvoiceQrWebShareOutcome.shared;
  } catch (e) {
    // المستخدم قفل قائمة المشاركة.
    try {
      final err = e as JSObject;
      if (err.has('name') &&
          err.getProperty<JSAny?>('name'.toJS)?.dartify() == 'AbortError') {
        return InvoiceQrWebShareOutcome.cancelled;
      }
    } catch (_) {}
    return InvoiceQrWebShareOutcome.unsupported;
  }
}

/// Web Share API: يشارك صورة الـ QR مع النص لو مدعوم، وإلا النص فقط.
Future<InvoiceQrWebShareOutcome> tryWebShareInvoiceQr({
  required String title,
  required String text,
  required Uint8List? png,
  required String fileName,
}) async {
  if (png != null) {
    try {
      final file = _JSFile(
        <JSAny?>[png.buffer.toJS].toJS,
        fileName,
        _obj({'type': 'image/png'}),
      );
      final data = _obj({
        'files': <Object?>[file],
        'title': title,
        'text': text,
      });
      if (_canShare(data)) return await _share(data);
    } catch (_) {}
  }
  try {
    final data = _obj({'title': title, 'text': text});
    if (_canShare(data)) return await _share(data);
  } catch (_) {}
  return InvoiceQrWebShareOutcome.unsupported;
}
