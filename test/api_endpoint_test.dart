import 'package:flutter_test/flutter_test.dart';
import 'package:wood_and_more_app/services/api_endpoint.dart';

void main() {
  group('ApiEndpointConfig', () {
    test('keeps Cloudflare first and Render as fallback', () {
      final urls = ApiEndpointConfig.parse({
        'apiBaseUrl': 'https://wood-more.woodmore.workers.dev/api/',
        'apiBaseUrls': [
          'https://wood-more.woodmore.workers.dev/api/',
          'https://wood-more-1qtv.onrender.com/',
        ],
      });

      expect(urls, [
        'https://wood-more.woodmore.workers.dev/api/',
        'https://wood-more-1qtv.onrender.com/',
      ]);
    });

    test('rewrites the same API path between both doors', () {
      final bases = [
        Uri.parse('https://wood-more.woodmore.workers.dev/api/'),
        Uri.parse('https://wood-more-1qtv.onrender.com/'),
      ];
      final cloudflareUrl = Uri.parse(
        'https://wood-more.woodmore.workers.dev/api/projects?active=true',
      );

      expect(
        ApiEndpointConfig.rewrite(cloudflareUrl, bases, bases[1]).toString(),
        'https://wood-more-1qtv.onrender.com/projects?active=true',
      );
      expect(
        ApiEndpointConfig.rewrite(
          Uri.parse('https://wood-more-1qtv.onrender.com/projects'),
          bases,
          bases[0],
        ).toString(),
        'https://wood-more.woodmore.workers.dev/api/projects',
      );
    });

    test('does not rewrite unrelated URLs', () {
      final bases = [
        Uri.parse('https://wood-more.woodmore.workers.dev/api/'),
        Uri.parse('https://wood-more-1qtv.onrender.com/'),
      ];

      expect(
        ApiEndpointConfig.rewrite(
          Uri.parse('https://example.com/projects'),
          bases,
          bases[0],
        ),
        isNull,
      );
    });
  });
}
