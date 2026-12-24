import type { ReactNode } from 'react';
import { BarChart3, FlaskConical, HelpCircle, Layers, LogOut, Play, Puzzle, Shield, Swords, Terminal } from 'lucide-react';
import type { GameRoom, UserProfile } from '@/types';
import { useTableDisplayPrefs } from '@/ui/game/displayPrefs';
import { TableSettingsPopover } from '@/ui/game/TableSettingsPopover';
import { TutorialOverlay, useTutorial } from '@/ui/tutorial';

export type AppTab = 'lobby' | 'decks' | 'puzzles' | 'sandbox' | 'stats';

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

const NAV_ITEMS: Array<{ id: AppTab; label: string; shortLabel: string; icon: typeof Play }> = [
  { id: 'lobby', label: 'Play / Lobby', shortLabel: 'Play', icon: Play },
  { id: 'decks', label: 'Decks', shortLabel: 'Decks', icon: Layers },
  { id: 'puzzles', label: 'Daily Puzzles', shortLabel: 'Puzzles', icon: Puzzle },
  { id: 'sandbox', label: 'Test Lab', shortLabel: 'Lab', icon: FlaskConical },
  { id: 'stats', label: 'Pod Stats', shortLabel: 'Stats', icon: BarChart3 },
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
      className="min-h-[100dvh] flex flex-col"
      style={{ backgroundColor: 'var(--bg-canvas)', color: 'var(--text-primary)' }}
    >
      <header
        className="sticky top-0 z-30 border-b safe-top"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-subtle)',
        }}
      >
        <div className="max-w-[1600px] mx-auto px-2.5 md:px-4 h-12 md:h-14 flex items-center justify-between gap-2 md:gap-4">
          {/* Brand + Primary Tabs (bottom bar on <md, inline top bar on md+) */}
          <div className="flex items-center gap-3 lg:gap-6 min-w-0">
            <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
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
                className="hidden lg:inline-block text-[10px] uppercase tracking-wider px-1.5 py-0.5 border"
                style={{
                  color: 'var(--text-muted)',
                  borderColor: 'var(--border-subtle)',
                  borderRadius: 'var(--radius-sm)',
                }}
              >
                Commander
              </span>
            </div>

            <nav
              aria-label="Main navigation"
              className="fixed bottom-0 inset-x-0 z-30 border-t flex items-stretch justify-around gap-0.5 sm:gap-1 px-1 sm:px-1.5 max-md:safe-bottom shadow-[0_-4px_16px_rgba(0,0,0,0.35)] bg-[var(--bg-surface)] border-[var(--border-subtle)] md:static md:inset-auto md:z-auto md:border-t-0 md:flex-row md:items-center md:justify-start md:gap-0.5 lg:gap-1 md:p-0 md:shadow-none md:bg-transparent"
            >
              {NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                const isActive = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    data-tutorial-target={`nav-${item.id}`}
                    onClick={() => onSelectTab(item.id)}
                    aria-label={item.label}
                    aria-current={isActive ? 'page' : undefined}
                    className="flex-1 md:flex-none min-w-0 min-h-[44px] md:min-h-0 my-1 md:my-0 px-0.5 sm:px-1 py-1 md:px-2 lg:px-2.5 xl:px-3 md:py-1.5 text-[11px] md:text-xs lg:text-sm font-medium flex flex-col md:flex-row items-center justify-center gap-0.5 md:gap-1.5 lg:gap-2 transition-colors cursor-pointer border"
                    style={{
                      backgroundColor: isActive ? 'var(--bg-elevated)' : 'transparent',
                      borderColor: isActive ? 'var(--border-strong)' : 'transparent',
                      color: isActive ? 'var(--text-primary)' : 'var(--text-secondary)',
                      borderRadius: 'var(--radius-md)',
                    }}
                  >
                    <Icon
                      className="w-4 h-4 shrink-0"
                      style={{ color: isActive ? 'var(--accent-primary)' : 'var(--text-muted)' }}
                      aria-hidden="true"
                    />
                    <span
                      aria-hidden="true"
                      className="lg:hidden text-[10px] md:text-xs leading-tight md:leading-normal truncate max-w-full md:whitespace-nowrap"
                    >
                      {item.shortLabel}
                    </span>
                    <span aria-hidden="true" className="hidden lg:inline whitespace-nowrap">
                      {item.label}
                    </span>
                  </button>
                );
              })}
            </nav>
          </div>

          {/* Right Status & User Controls */}
          <div className="flex items-center gap-1.5 md:gap-2 lg:gap-2.5 shrink-0">
            {activeRoom && (
              <button
                type="button"
                onClick={onResumeRoom}
                className="inline-flex items-center gap-1.5 md:gap-2 px-2 md:px-2.5 py-1 text-xs font-medium border cursor-pointer"
                style={{
                  backgroundColor: 'rgba(59, 130, 246, 0.12)',
                  borderColor: 'var(--accent-primary)',
                  color: 'var(--text-primary)',
                  borderRadius: 'var(--radius-sm)',
                }}
                title={`Return to active room: ${activeRoom.name} (${activeRoom.code})`}
              >
                <span
                  className="w-2 h-2 rounded-full shrink-0"
                  style={{
                    backgroundColor:
                      activeRoom.status === 'playing'
                        ? 'var(--status-success)'
                        : 'var(--status-warning)',
                  }}
                />
                <span className="hidden xl:inline truncate max-w-[140px]">{activeRoom.name}</span>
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
              className="hidden lg:inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium border"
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
              className="flex items-center gap-2 px-1.5 sm:pl-2 sm:pr-2.5 py-1 border text-xs"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                borderColor: 'var(--border-subtle)',
                borderRadius: 'var(--radius-md)',
              }}
              title={user.displayName}
            >
              <span
                className="w-5 h-5 rounded-full flex items-center justify-center text-[11px] font-semibold shrink-0"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  color: 'var(--accent-primary)',
                }}
              >
                {user.displayName.slice(0, 1).toUpperCase()}
              </span>
              <span className="hidden sm:inline font-medium max-w-[80px] lg:max-w-[120px] truncate">
                {user.displayName}
              </span>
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
              className="px-2 md:px-2.5 py-1.5 text-xs font-medium flex items-center gap-1.5 border transition-colors cursor-pointer hover:brightness-110"
              style={{
                backgroundColor: tutorial.isOpen ? 'rgba(59, 130, 246, 0.16)' : 'var(--bg-canvas)',
                borderColor: tutorial.isOpen ? 'var(--accent-primary)' : 'var(--border-subtle)',
                color: tutorial.isOpen ? 'var(--accent-hover)' : 'var(--text-secondary)',
                borderRadius: 'var(--radius-md)',
              }}
            >
              <HelpCircle className="w-3.5 h-3.5" aria-hidden="true" />
              <span className="hidden lg:inline">Guide</span>
            </button>

            <button
              type="button"
              onClick={() => void onSignOut()}
              aria-label="Sign out"
              title="Sign out"
              className="px-2 md:px-2.5 py-1.5 text-xs font-medium flex items-center gap-1.5 border transition-colors cursor-pointer hover:brightness-110"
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

      <main className="flex-1 w-full max-w-[1600px] mx-auto px-3 sm:px-4 py-4 md:py-5 pb-[calc(4.75rem+env(safe-area-inset-bottom,0px))] md:pb-5">
        {children}
      </main>

      <TutorialOverlay controller={tutorial} />
    </div>
  );
}
