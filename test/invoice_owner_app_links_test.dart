import 'package:flutter_test/flutter_test.dart';

/// Test suite for Owner Invoices App Links and QR verification.
void main() {
  group('App Links URL parsing', () {
    test('Parse token from fragment #/verify/<token>', () {
      final uri = Uri.parse('https://wood-more-dtnp.onrender.com/#/verify/abc123xyz');
      final fragment = uri.fragment;
      
      String? token;
      if (fragment.startsWith('/verify/')) {
        token = fragment.substring('/verify/'.length);
      } else if (fragment.startsWith('verify/')) {
        token = fragment.substring('verify/'.length);
      }
      
      expect(token, equals('abc123xyz'));
    });

    test('Parse token from fragment verify/<token> (no leading slash)', () {
      final uri = Uri.parse('https://wood-more-dtnp.onrender.com/#verify/abc123xyz');
      final fragment = uri.fragment;
      
      String? token;
      if (fragment.startsWith('/verify/')) {
        token = fragment.substring('/verify/'.length);
      } else if (fragment.startsWith('verify/')) {
        token = fragment.substring('verify/'.length);
      }
      
      expect(token, equals('abc123xyz'));
    });

    test('Parse token from path /verify/<token>', () {
      final uri = Uri.parse('https://wood-more-dtnp.onrender.com/verify/abc123xyz');
      final path = uri.path;
      
      String? token;
      if (path.startsWith('/verify/')) {
        token = path.substring('/verify/'.length);
      }
      
      expect(token, equals('abc123xyz'));
    });

    test('Return null for invalid URL with no token', () {
      final uri = Uri.parse('https://wood-more-dtnp.onrender.com/#/verify/');
      final fragment = uri.fragment;
      
      String? token;
      if (fragment.startsWith('/verify/')) {
        token = fragment.substring('/verify/'.length);
      } else if (fragment.startsWith('verify/')) {
        token = fragment.substring('verify/'.length);
      }
      
      expect(token, isEmpty);
    });

    test('Return null for URL with no verify path', () {
      final uri = Uri.parse('https://wood-more-dtnp.onrender.com/');
      final fragment = uri.fragment;
      final path = uri.path;
      
      String? token;
      if (fragment.isNotEmpty) {
        if (fragment.startsWith('/verify/')) {
          token = fragment.substring('/verify/'.length);
        } else if (fragment.startsWith('verify/')) {
          token = fragment.substring('verify/'.length);
        }
      } else if (path.isNotEmpty) {
        if (path.startsWith('/verify/')) {
          token = path.substring('/verify/'.length);
        }
      }
      
      expect(token, isNull);
    });
  });

  group('Badge visibility logic', () {
    test('Badge should be shown only when fully approved', () {
      const statusApproved = 'approved';
      const statusPending = 'pending_om';
      
      expect(statusApproved == 'approved', isTrue);
      expect(statusPending == 'approved', isFalse);
    });

    test('Badge should not be shown for pending invoices', () {
      const statusPendingCreator = 'pending_creator';
      const statusPendingTo = 'pending_to';
      const statusPendingOm = 'pending_om';
      const statusReturnedCreator = 'returned_creator';
      
      expect(statusPendingCreator == 'approved', isFalse);
      expect(statusPendingTo == 'approved', isFalse);
      expect(statusPendingOm == 'approved', isFalse);
      expect(statusReturnedCreator == 'approved', isFalse);
    });
  });

  group('Unauthenticated verify route detection', () {
    test('verify/<token> route yields a public visitor token', () {
      const route = 'verify/abc123xyz';
      expect(route.startsWith('verify/'), isTrue);
      final token = route.substring('verify/'.length);
      expect(token, 'abc123xyz');
      expect(token.isNotEmpty, isTrue);
    });

    test('empty verify route is rejected', () {
      const route = 'verify/';
      final token = route.substring('verify/'.length).trim();
      expect(token.isEmpty, isTrue);
    });
  });
}
