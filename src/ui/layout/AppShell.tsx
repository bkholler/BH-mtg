import type { ReactNode } from 'react';
import { BarChart3, FlaskConical, HelpCircle, Layers, LogOut, Play, Shield, Swords, Terminal } from 'lucide-react';
import type { GameRoom, UserProfile } from '@/types';
import { useTableDisplayPrefs } from '@/ui/game/displayPrefs';
import { TableSettingsPopover } from '@/ui/game/TableSettingsPopover';
import { TutorialOverlay, useTutorial } from '@/ui/tutorial';

export type AppTab = 'lobby' | 'decks' | 'sandbox' | 'stats';

export interface AppShellProps {
  activeTab: AppTab;
  onSelectTab: (tab: AppTab) => void;
  user: UserProfile;
  mode: 'firebase' | 'local-dev';
  activeRoom: GameRoom | null;
  onResumeRoom?: () => void;
  onSignOut: () => Promise<void>;
  children: ReactNode;
}

const NAV_ITEMS: Array<{ id: AppTab; label: string; icon: typeof Play }> = [
  { id: 'lobby', label: 'Play / Lobby', icon: Play },
  { id: 'decks', label: 'Decks', icon: Layers },
  { id: 'sandbox', label: 'Test Lab', icon: FlaskConical },
  { id: 'stats', label: 'Pod Stats', icon: BarChart3 },
];

export function AppShell({
  activeTab,
  onSelectTab,
  user,
  mode,
  activeRoom,
  onResumeRoom,
  onSignOut,
  children,
}: AppShellProps) {
  const { prefs, updatePrefs, applyPreset, resetPrefs } = useTableDisplayPrefs();
  const tutorial = useTutorial('shell');

  return (
    <div
      className="min-h-screen flex flex-col"
      style={{ backgroundColor: 'var(--bg-canvas)', color: 'var(--text-primary)' }}
    >
      <header
        className="sticky top-0 z-30 border-b"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-subtle)',
        }}
      >
        <div className="max-w-[1600px] mx-auto px-4 h-14 flex items-center justify-between gap-4">
          {/* Brand + Primary Tabs */}
          <div className="flex items-center gap-6 min-w-0">
            <div className="flex items-center gap-2 shrink-0">
              <div
                className="w-7 h-7 flex items-center justify-center border"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-strong)',
                  borderRadius: 'var(--radius-sm)',
                }}
              >
                <Swords className="w-4 h-4" style={{ color: 'var(--accent-primary)' }} />
              </div>
              <span className="font-semibold text-sm tracking-tight">BH-MTG</span>
              <span
                className="hidden sm:inline-block text-[10px] uppercase tracking-wider px-1.5 py-0.5 border"
                style={{
                  color: 'var(--text-muted)',
                  borderColor: 'var(--border-subtle)',
                  borderRadius: 'var(--radius-sm)',
                }}
              >
                Commander
              </span>
            </div>

            <nav aria-label="Main navigation" className="flex items-center gap-1">
              {NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                const isActive = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    data-tutorial-target={`nav-${item.id}`}
                    onClick={() => onSelectTab(item.id)}
                    aria-current={isActive ? 'page' : undefined}
                    className="px-3 py-1.5 text-sm font-medium flex items-center gap-2 transition-colors cursor-pointer border"
                    style={{
                      backgroundColor: isActive ? 'var(--bg-elevated)' : 'transparent',
                      borderColor: isActive ? 'var(--border-strong)' : 'transparent',
                      color: isActive ? 'var(--text-primary)' : 'var(--text-secondary)',
                      borderRadius: 'var(--radius-md)',
                    }}
                  >
                    <Icon
                      className="w-4 h-4"
                      style={{ color: isActive ? 'var(--accent-primary)' : 'var(--text-muted)' }}
                    />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </nav>
          </div>

          {/* Right Status & User Controls */}
          <div className="flex items-center gap-2.5 shrink-0">
            {activeRoom && (
              <button
                type="button"
                onClick={onResumeRoom}
                className="hidden md:inline-flex items-center gap-2 px-2.5 py-1 text-xs font-medium border cursor-pointer"
                style={{
                  backgroundColor: 'rgba(59, 130, 246, 0.12)',
                  borderColor: 'var(--accent-primary)',
                  color: 'var(--text-primary)',
                  borderRadius: 'var(--radius-sm)',
                }}
                title="Return to active room"
              >
                <span
                  className="w-2 h-2 rounded-full"
                  style={{
                    backgroundColor:
                      activeRoom.status === 'playing'
                        ? 'var(--status-success)'
                        : 'var(--status-warning)',
                  }}
                />
                <span className="truncate max-w-[140px]">{activeRoom.name}</span>
                <span
                  className="px-1 py-0.2 text-[10px]"
                  style={{
                    backgroundColor: 'var(--bg-canvas)',
                    color: 'var(--text-secondary)',
                    fontFamily: 'var(--font-mono)',
                    borderRadius: 'var(--radius-sm)',
                  }}
                >
                  {activeRoom.code}
                </span>
              </button>
            )}

            <span
              className="hidden sm:inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium border"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: 'var(--border-subtle)',
                color: mode === 'local-dev' ? 'var(--status-warning)' : 'var(--status-success)',
                borderRadius: 'var(--radius-sm)',
              }}
              title={
                mode === 'local-dev'
                  ? 'Running in automatic Local Dev Mode (no Firebase env keys)'
                  : 'Connected to Firebase'
              }
            >
              {mode === 'local-dev' ? (
                <>
                  <Terminal className="w-3 h-3" />
                  Local Dev
                </>
              ) : (
                <>
                  <Shield className="w-3 h-3" />
                  Firebase
                </>
              )}
            </span>

            <div
              className="flex items-center gap-2 pl-2 pr-2.5 py-1 border text-xs"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                borderColor: 'var(--border-subtle)',
                borderRadius: 'var(--radius-md)',
              }}
            >
              <span
                className="w-5 h-5 rounded-full flex items-center justify-center text-[11px] font-semibold"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  color: 'var(--accent-primary)',
                }}
              >
                {user.displayName.slice(0, 1).toUpperCase()}
              </span>
              <span className="font-medium max-w-[120px] truncate">{user.displayName}</span>
            </div>

            <TableSettingsPopover
              prefs={prefs}
              onUpdatePrefs={updatePrefs}
              onApplyPreset={applyPreset}
              onResetPrefs={resetPrefs}
              variant="shell"
            />

            <button
              type="button"
              data-tutorial-target="shell-guide-btn"
              onClick={() => tutorial.openTour('shell')}
              aria-label="Open Website Guide"
              title="Interactive Website & Controls Guide"
              className="px-2.5 py-1.5 text-xs font-medium flex items-center gap-1.5 border transition-colors cursor-pointer hover:brightness-110"
              style={{
                backgroundColor: tutorial.isOpen ? 'rgba(59, 130, 246, 0.16)' : 'var(--bg-canvas)',
                borderColor: tutorial.isOpen ? 'var(--accent-primary)' : 'var(--border-subtle)',
                color: tutorial.isOpen ? 'var(--accent-hover)' : 'var(--text-secondary)',
                borderRadius: 'var(--radius-md)',
              }}
            >
              <HelpCircle className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Guide</span>
            </button>

            <button
              type="button"
              onClick={() => void onSignOut()}
              aria-label="Sign out"
              title="Sign out"
              className="px-2.5 py-1.5 text-xs font-medium flex items-center gap-1.5 border transition-colors cursor-pointer hover:brightness-110"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-secondary)',
                borderRadius: 'var(--radius-md)',
              }}
            >
              <LogOut className="w-3.5 h-3.5" />
              <span className="hidden lg:inline">Sign Out</span>
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 w-full max-w-[1600px] mx-auto px-4 py-5">{children}</main>

      <TutorialOverlay controller={tutorial} />
    </div>
  );
}
