import 'package:flutter_test/flutter_test.dart';
import 'package:wood_and_more_app/models/invoices_owner_model.dart';

void main() {
  group('InvoicesOwnerVerifyData public payload', () {
    test('parses visitor-safe public-verify JSON without id/updated_at', () {
      final data = InvoicesOwnerVerifyData.fromMap({
        'project_id': 7,
        'project_name': 'Gate Villa',
        'extract_number': 'final 01',
        'status': 'pending_qs',
        'is_fully_approved': false,
        'current_waiting_on': 'QS Name',
        'created_at': '2026-03-01T10:00:00.000Z',
        'approved_at': null,
        'path_actions': [
          {
            'id': 1,
            'actor_user_id': 2,
            'actor_user_name': 'Creator',
            'action': 'submit',
            'created_at': '2026-03-01T10:00:00.000Z',
          },
        ],
        'attachments_available': false,
        'attachments': [],
      });

      expect(data.id, isNull);
      expect(data.updatedAt, isNull);
      expect(data.projectId, 7);
      expect(data.projectName, 'Gate Villa');
      expect(data.extractNumber, 'final 01');
      expect(data.isFullyApproved, isFalse);
      expect(data.currentWaitingOn, 'QS Name');
      expect(data.attachmentsAvailable, isFalse);
      expect(data.attachments, isEmpty);
      expect(data.pathActions, hasLength(1));
      expect(data.pathActions.first.actorUserName, 'Creator');
      expect(data.pathActions.first.comment, isNull);
      expect(data.statusLabelAr, 'بانتظار QS');
    });

    test('parses approved public payload with attachment metadata', () {
      final data = InvoicesOwnerVerifyData.fromMap({
        'project_id': 3,
        'project_name': 'North Site',
        'extract_number': '02',
        'status': 'approved',
        'is_fully_approved': true,
        'current_waiting_on': null,
        'created_at': '2026-03-01T10:00:00.000Z',
        'approved_at': '2026-03-05T12:00:00.000Z',
        'path_actions': const [],
        'attachments_available': true,
        'attachments': [
          {
            'id': 11,
            'file_name': 'extract.pdf',
            'mime_type': 'application/pdf',
            'created_at': '2026-03-02T09:00:00.000Z',
          },
        ],
      });

      expect(data.isFullyApproved, isTrue);
      expect(data.attachmentsAvailable, isTrue);
      expect(data.attachments, hasLength(1));
      expect(data.attachments.first.fileName, 'extract.pdf');
      expect(data.attachments.first.mimeType, 'application/pdf');
      expect(data.attachments.first.id, 11);
      expect(data.statusLabelAr, 'معتمد نهائياً');
    });

    test('still parses authenticated verify payload with id and count', () {
      final data = InvoicesOwnerVerifyData.fromMap({
        'id': 42,
        'project_id': 1,
        'project_name': 'Auth Project',
        'attachments_count': 2,
        'extract_number': 'A-1',
        'status': 'pending_om',
        'is_fully_approved': false,
        'current_waiting_on': 'OM',
        'created_at': '2026-03-01T10:00:00.000Z',
        'updated_at': '2026-03-02T11:00:00.000Z',
        'approved_at': null,
        'path_actions': const [],
      });

      expect(data.id, 42);
      expect(data.attachmentsCount, 2);
      expect(data.attachmentsAvailable, isNull);
      expect(data.attachments, isEmpty);
      expect(data.updatedAt, isNotNull);
      expect(data.statusLabelAr, isNotEmpty);
    });
  });

  group('visitor attachment visibility rules', () {
    test('locked when attachments_available is false', () {
      final data = InvoicesOwnerVerifyData.fromMap({
        'project_name': 'P',
        'status': 'pending_qs',
        'is_fully_approved': false,
        'created_at': '2026-03-01T10:00:00.000Z',
        'attachments_available': false,
        'attachments': [],
        'path_actions': const [],
      });
      expect(data.attachmentsAvailable, isFalse);
      expect(data.attachments, isEmpty);
    });

    test('approved with empty attachments list', () {
      final data = InvoicesOwnerVerifyData.fromMap({
        'project_name': 'P',
        'status': 'approved',
        'is_fully_approved': true,
        'created_at': '2026-03-01T10:00:00.000Z',
        'attachments_available': true,
        'attachments': [],
        'path_actions': const [],
      });
      expect(data.attachmentsAvailable, isTrue);
      expect(data.attachments, isEmpty);
    });
  });
}
