import 'package:flutter/material.dart';

import '../models/user_model.dart';
import '../services/route_persistence.dart';
import '../services/route_restore.dart';
import 'home_screen.dart';
import 'self_workers_screen.dart';

/// محور إدارة الذاتي: العمالة + خطط اليوم/الغد (الذاتي).
class SelfExecHubScreen extends StatelessWidget {
  final UserModel currentUser;

  const SelfExecHubScreen({super.key, required this.currentUser});

  static const _children = <_SelfExecChild>[
    _SelfExecChild(
      id: 'self_workers',
      routeName: 'self-workers',
      title: 'إدارة العمالة',
      subtitle: 'إضافة وتعديل عمال الذاتي وتخصصاتهم (HDF / WPC)',
      icon: Icons.groups_outlined,
      enabled: true,
    ),
    _SelfExecChild(
      id: 'self_tomorrow_plan',
      routeName: 'self-tomorrow-plan',
      title: 'خطة عمل الغد (الذاتي)',
      subtitle: 'قريبًا',
      icon: Icons.event_note_outlined,
      enabled: false,
    ),
    _SelfExecChild(
      id: 'self_today_plan',
      routeName: 'self-today-plan',
      title: 'خطة عمل اليوم (الذاتي)',
      subtitle: 'قريبًا',
      icon: Icons.today_outlined,
      enabled: false,
    ),
  ];

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(
        title: const Text('إدارة الذاتي'),
        backgroundColor: const Color(0xFF1B5E20),
        foregroundColor: Colors.white,
        leading: IconButton(
          icon: const Icon(Icons.arrow_back),
          onPressed: () async {
            await saveLastRoute('home');
            if (!context.mounted) return;
            Navigator.of(context).pushReplacement(
              MaterialPageRoute(
                builder: (_) => HomeScreen(currentUser: currentUser),
              ),
            );
          },
        ),
      ),
      body: ListView(
        padding: const EdgeInsets.all(20),
        children: [
          for (var i = 0; i < _children.length; i++) ...[
            if (i > 0) const SizedBox(height: 16),
            _HubCard(
              icon: _children[i].icon,
              title: _children[i].title,
              subtitle: _children[i].subtitle,
              enabled: _children[i].enabled,
              onTap: _children[i].enabled
                  ? () => _openChild(context, _children[i])
                  : null,
            ),
          ],
        ],
      ),
    );
  }

  Future<void> _openChild(BuildContext context, _SelfExecChild child) async {
    if (child.id != 'self_workers') return;
    await pushAndSaveRoute(
      context,
      child.routeName,
      SelfWorkersScreen(currentUser: currentUser),
    );
  }
}

class _SelfExecChild {
  final String id;
  final String routeName;
  final String title;
  final String subtitle;
  final IconData icon;
  final bool enabled;

  const _SelfExecChild({
    required this.id,
    required this.routeName,
    required this.title,
    required this.subtitle,
    required this.icon,
    required this.enabled,
  });
}

class _HubCard extends StatelessWidget {
  final IconData icon;
  final String title;
  final String subtitle;
  final bool enabled;
  final VoidCallback? onTap;

  const _HubCard({
    required this.icon,
    required this.title,
    required this.subtitle,
    required this.enabled,
    required this.onTap,
  });

  @override
  Widget build(BuildContext context) {
    final color = enabled ? const Color(0xFF1B5E20) : Colors.grey.shade500;
    return Opacity(
      opacity: enabled ? 1 : 0.72,
      child: Card(
        elevation: enabled ? 2 : 0,
        child: InkWell(
          onTap: onTap,
          borderRadius: BorderRadius.circular(12),
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 20),
            child: Row(
              children: [
                Icon(icon, size: 40, color: color),
                const SizedBox(width: 16),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        title,
                        style: TextStyle(
                          fontSize: 18,
                          fontWeight: FontWeight.bold,
                          color: enabled ? null : Colors.grey.shade700,
                        ),
                      ),
                      const SizedBox(height: 4),
                      Text(
                        subtitle,
                        style: TextStyle(color: Colors.grey.shade700),
                      ),
                    ],
                  ),
                ),
                if (!enabled)
                  Container(
                    padding:
                        const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
                    decoration: BoxDecoration(
                      color: Colors.grey.shade200,
                      borderRadius: BorderRadius.circular(8),
                    ),
                    child: Text(
                      'قريبًا',
                      style: TextStyle(
                        fontSize: 12,
                        color: Colors.grey.shade700,
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                  )
                else
                  const Icon(Icons.chevron_left),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
