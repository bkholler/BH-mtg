import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ALLOWED_ARCHIDEKT_DECK_PROXY_KEY,
  ALLOWED_ARCHIDEKT_PROFILE_PROXY_KEY,
  archidektProxyGuardMiddleware,
  bypassDisallowedProxyRequest,
  isAllowedArchidektProxyUrl,
} from '@/services/archidektProxyGuard';
import {
  ACCESS_DENIED_MESSAGE,
  UNVERIFIED_EMAIL_MESSAGE,
  authService,
  isValidEmailFormat,
  normalizeEmail,
  verifyAndEnforceFirebaseUser,
} from '@/services/authService';
import { archidektService } from '@/services/archidektService';
import { roomService } from '@/services/roomService';
import { getAppMode, isFirebaseConfigured } from '@/services/firebaseClient';
import { localStore } from '@/services/localStore';
import { SAMPLE_DECKS } from '@/data';
import { createGame, mergePrivateView, redactGameStateForPublic } from '@/engine';
import { validateRoomActionIntent } from '@/App';

describe('Security & Strict Email Whitelist Authentication', () => {
  beforeEach(() => {
    localStore.clear();
  });

  it('runs in Local Dev Mode automatically when Firebase env vars are absent', () => {
    expect(isFirebaseConfigured()).toBe(false);
    expect(getAppMode()).toBe('local-dev');
  });

  it('allows whitelisted pod members in Local Dev Mode with case & whitespace normalization', async () => {
    expect(normalizeEmail('  Ben@POD.local  ')).toBe('ben@pod.local');
    expect(await authService.checkEmailWhitelisted('  BEN@POD.LOCAL ')).toBe(true);

    const res = await authService.signInLocalDev('  Ben@Pod.Local  ');
    expect(res.ok).toBe(true);
    expect(res.user?.email).toBe('ben@pod.local');
    expect(res.user?.uid).toBe('local-ben');
    expect(res.user?.isLocalDev).toBe(true);
  });

  it('blocks foreign, malformed, and trick emails in Local Dev Mode and clears existing sessions', async () => {
    // First sign in as a valid whitelisted user
    const valid = await authService.signInLocalDev('ben@pod.local');
    expect(valid.ok).toBe(true);

    const forbiddenInputs = [
      'stranger@example.com',
      'attacker@gmail.com',
      'ben@pod.local.evil.com',
      'notben@pod.local',
      'ben@pod.local\nadmin@pod.local',
      'ben@pod.local\u0000',
      '   ',
      '',
      'not-an-email',
      'ben@pod.local extra',
    ];

    for (const email of forbiddenInputs) {
      expect(await authService.checkEmailWhitelisted(email)).toBe(false);
      const res = await authService.signInLocalDev(email);
      expect(res.ok).toBe(false);
      expect(res.user).toBeUndefined();
      expect(res.error).toBe(ACCESS_DENIED_MESSAGE);
    }

    // Confirm previous valid session was cleared upon rejection
    let observedUser: unknown = 'unset';
    const unsub = authService.subscribeAuth((snap) => {
      observedUser = snap.user;
    });
    unsub();
    expect(observedUser).toBeNull();
  });

  it('rejects Firestore path separators and traversal tokens in email addresses', () => {
    expect(isValidEmailFormat('a/b@c.com')).toBe(false);
    expect(isValidEmailFormat('a\\b@c.com')).toBe(false);
    expect(isValidEmailFormat('a..b@c.com')).toBe(false);
    expect(isValidEmailFormat('a#b@c.com')).toBe(false);
    expect(isValidEmailFormat('a?b@c.com')).toBe(false);
    expect(isValidEmailFormat('ben@pod.local')).toBe(true);
  });

  it('immediately purges tampered localStorage sessions, corrupted JSON, and pins canonical uid/sanitized profile fields', () => {
    // 1. Foreign email in localStorage -> purged immediately
    localStore.setItem(
      'bh-mtg:local-auth-user',
      JSON.stringify({
        uid: 'evil-uid',
        email: 'stranger@evil.com',
        displayName: 'Intruder',
        isLocalDev: true,
        createdAt: new Date().toISOString(),
        lastSeenAt: new Date().toISOString(),
      })
    );

    let snapshotUser: unknown = 'unset';
    let unsub = authService.subscribeAuth((snap) => {
      snapshotUser = snap.user;
    });
    unsub();

    expect(snapshotUser).toBeNull();
    expect(localStore.getItem('bh-mtg:local-auth-user')).toBeNull();

    // 2. Corrupted JSON in localStorage -> purged immediately
    localStore.setItem('bh-mtg:local-auth-user', '{not-valid-json');
    unsub = authService.subscribeAuth((snap) => {
      snapshotUser = snap.user;
    });
    unsub();
    expect(snapshotUser).toBeNull();
    expect(localStore.getItem('bh-mtg:local-auth-user')).toBeNull();

    // 3. Whitelisted email with tampered uid, oversized displayName, and javascript: photoURL
    localStore.setItem(
      'bh-mtg:local-auth-user',
      JSON.stringify({
        uid: 'spoofed-host-uid',
        email: 'BEN@POD.LOCAL',
        displayName: 'X'.repeat(120),
        photoURL: 'javascript:alert(1)',
        isLocalDev: true,
        createdAt: new Date().toISOString(),
        lastSeenAt: new Date().toISOString(),
      })
    );
    let sanitizedUser: { uid: string; email: string; displayName: string; photoURL?: string } | null = null;
    unsub = authService.subscribeAuth((snap) => {
      sanitizedUser = snap.user;
    });
    unsub();
    expect(sanitizedUser).not.toBeNull();
    expect(sanitizedUser!.uid).toBe('local-ben'); // pinned to canonical whitelist uid!
    expect(sanitizedUser!.email).toBe('ben@pod.local');
    expect(sanitizedUser!.displayName.length).toBe(60);
    expect(sanitizedUser!.photoURL).toBeUndefined();
  });

  it('Firebase verification immediately calls forceSignOut for foreign, unverified, or permission-denied users', async () => {
    // 1. Foreign email (not in Firestore whitelist doc)
    const signOutForeign = vi.fn(async () => undefined);
    const foreignRes = await verifyAndEnforceFirebaseUser({
      fbUser: {
        uid: 'u1',
        email: 'stranger@gmail.com',
        emailVerified: true,
        displayName: 'Stranger',
        photoURL: null,
      },
      checkWhitelistDoc: async () => false,
      forceSignOut: signOutForeign,
    });
    expect(foreignRes.ok).toBe(false);
    expect(foreignRes.deniedEmail).toBe('stranger@gmail.com');
    expect(foreignRes.error).toBe(ACCESS_DENIED_MESSAGE);
    expect(signOutForeign).toHaveBeenCalledTimes(1);

    // 2. Unverified email EVEN IF on the whitelist
    const signOutUnverified = vi.fn(async () => undefined);
    const unverifiedRes = await verifyAndEnforceFirebaseUser({
      fbUser: {
        uid: 'u2',
        email: 'ben@pod.local',
        emailVerified: false,
        displayName: 'Ben',
        photoURL: null,
      },
      checkWhitelistDoc: async () => true,
      forceSignOut: signOutUnverified,
    });
    expect(unverifiedRes.ok).toBe(false);
    expect(unverifiedRes.error).toBe(UNVERIFIED_EMAIL_MESSAGE);
    expect(signOutUnverified).toHaveBeenCalledTimes(1);

    // 3. Firestore permission-denied throws -> must FAIL CLOSED and sign out
    const signOutPermDenied = vi.fn(async () => undefined);
    const permDeniedRes = await verifyAndEnforceFirebaseUser({
      fbUser: {
        uid: 'u3',
        email: 'stranger@gmail.com',
        emailVerified: true,
        displayName: 'Stranger',
        photoURL: null,
      },
      checkWhitelistDoc: async () => {
        throw new Error('Missing or insufficient permissions.');
      },
      forceSignOut: signOutPermDenied,
    });
    expect(permDeniedRes.ok).toBe(false);
    expect(permDeniedRes.error).toBe(ACCESS_DENIED_MESSAGE);
    expect(signOutPermDenied).toHaveBeenCalledTimes(1);

    // 4. Env allowlist defense-in-depth rejects unlisted email before even checking Firestore
    const signOutEnvBlocked = vi.fn(async () => undefined);
    const checkDocSpy = vi.fn(async () => true);
    const envBlockedRes = await verifyAndEnforceFirebaseUser({
      fbUser: {
        uid: 'u4',
        email: 'other@gmail.com',
        emailVerified: true,
        displayName: 'Other',
        photoURL: null,
      },
      envAllowedEmails: ['ben@pod.local'],
      checkWhitelistDoc: checkDocSpy,
      forceSignOut: signOutEnvBlocked,
    });
    expect(envBlockedRes.ok).toBe(false);
    expect(signOutEnvBlocked).toHaveBeenCalledTimes(1);
    expect(checkDocSpy).not.toHaveBeenCalled();

    // 5. Verified + whitelisted user succeeds without calling forceSignOut (normalizing envAllowedEmails & sanitizing photoURL)
    const signOutAllowed = vi.fn(async () => undefined);
    const allowedRes = await verifyAndEnforceFirebaseUser({
      fbUser: {
        uid: 'u5',
        email: '  BEN@Pod.Local ',
        emailVerified: true,
        displayName: 'Ben',
        photoURL: 'https://example.com/avatar.png',
      },
      envAllowedEmails: ['  BEN@POD.LOCAL  '],
      checkWhitelistDoc: async (email) => email === 'ben@pod.local',
      forceSignOut: signOutAllowed,
    });
    expect(allowedRes.ok).toBe(true);
    expect(allowedRes.user?.email).toBe('ben@pod.local');
    expect(allowedRes.user?.uid).toBe('u5');
    expect(allowedRes.user?.photoURL).toBe('https://example.com/avatar.png');
    expect(signOutAllowed).not.toHaveBeenCalled();
  });
});

describe('Firestore Security Rules Static Audit (firestore.rules)', () => {
  const rulesText = readFileSync(resolve(process.cwd(), 'firestore.rules'), 'utf8');

  it('defines strict isWhitelisted() requiring verified email, lowercase whitelist doc, and enabled != false', () => {
    expect(rulesText).toMatch(/function isAuthenticatedEmail\(\)/);
    expect(rulesText).toMatch(/request\.auth != null/);
    expect(rulesText).toMatch(/request\.auth\.token\.email != null/);
    expect(rulesText).toMatch(/request\.auth\.token\.email_verified == true/);
    expect(rulesText).toMatch(
      /exists\(\/databases\/\$\(database\)\/documents\/whitelist\/\$\(request\.auth\.token\.email\.lower\(\)\)\)/
    );
    expect(rulesText).toMatch(/data\.get\('enabled',\s*true\)\s*!=\s*false/);
  });

  it('locks down whitelist/{emailId} to own-doc get only and denies all client writes & listing', () => {
    const whitelistBlock = rulesText.match(/match \/whitelist\/\{emailId\}\s*\{[\s\S]*?\n\s*\}/);
    expect(whitelistBlock).not.toBeNull();
    const block = whitelistBlock![0];
    expect(block).toMatch(/allow get:\s*if isAuthenticatedEmail\(\)/);
    expect(block).toMatch(/request\.auth\.token\.email\.lower\(\) == emailId/);
    expect(block).toMatch(/allow list, create, update, delete:\s*if false;/);
  });

  it('requires isWhitelisted() on every single application collection, blocks room/action hijacking, and denies default catch-all', () => {
    const collections = [
      /match \/users\/\{uid\}\s*\{[\s\S]*?\n\s*\}/,
      /match \/decks\/\{deckId\}\s*\{[\s\S]*?\n\s*\}/,
      /match \/rooms\/\{roomId\}\s*\{[\s\S]*?\n\s*\}/,
      /match \/privateViews\/\{playerId\}\s*\{[\s\S]*?\n\s*\}/,
      /match \/actions\/\{actionId\}\s*\{[\s\S]*?\n\s*\}/,
      /match \/matches\/\{matchId\}\s*\{[\s\S]*?\n\s*\}/,
      /match \/stats\/\{statId\}\s*\{[\s\S]*?\n\s*\}/,
      /match \/replays\/\{replayId\}\s*\{[\s\S]*?\n\s*\}/,
    ];

    for (const pattern of collections) {
      const match = rulesText.match(pattern);
      expect(match, `Missing rules block for ${pattern}`).not.toBeNull();
      expect(match![0]).toMatch(/isWhitelisted\(\)/);
    }

    // Rooms must prevent non-host takeover of hostUid/publicState/status
    expect(rulesText).toMatch(/request\.resource\.data\.hostUid == resource\.data\.hostUid/);
    expect(rulesText).toMatch(/affectedKeys\(\)\.hasOnly\(\['seats',\s*'updatedAt'\]\)/);

    // Decks must enforce private/public visibility on read and validate visibility on write
    const decksBlock = rulesText.match(/match \/decks\/\{deckId\}\s*\{[\s\S]*?\n\s*\}/);
    expect(decksBlock![0]).toMatch(
      /resource\.data\.ownerUid == request\.auth\.uid \|\| resource\.data\.visibility == 'public'/
    );
    expect(decksBlock![0]).toMatch(
      /request\.resource\.data\.get\('visibility',\s*'private'\) in \['public',\s*'private'\]/
    );

    // Seat deck snapshots must restrict access strictly to the seat player or room host and deny listing
    const seatDecksBlock = rulesText.match(/match \/seatDecks\/\{playerId\}\s*\{[\s\S]*?\n\s*\}/);
    expect(seatDecksBlock).not.toBeNull();
    expect(seatDecksBlock![0]).toMatch(/allow get:\s*if isWhitelisted\(\)/);
    expect(seatDecksBlock![0]).toMatch(/allow list:\s*if false;/);
    expect(seatDecksBlock![0]).toMatch(/request\.auth\.uid == playerId \|\| isRoomHost\(roomId\)/);

    // Private views must restrict get strictly to the seat player or room host and deny listing
    const privateViewsBlock = rulesText.match(
      /match \/privateViews\/\{playerId\}\s*\{[\s\S]*?\n\s*\}/
    );
    expect(privateViewsBlock![0]).toMatch(/allow get:\s*if isWhitelisted\(\)/);
    expect(privateViewsBlock![0]).toMatch(/allow list:\s*if false;/);
    expect(privateViewsBlock![0]).toMatch(/request\.auth\.uid == playerId \|\| isRoomHost\(roomId\)/);
    expect(privateViewsBlock![0]).toMatch(/allow write:\s*if isWhitelisted\(\) && isRoomHost\(roomId\)/);

    // Actions must prevent cross-player impersonation, spectator submission, & pre-processed forging
    const actionsBlock = rulesText.match(/match \/actions\/\{actionId\}\s*\{[\s\S]*?\n\s*\}/);
    expect(actionsBlock![0]).toMatch(/isSeatedInRoom\(roomId\)/);
    expect(actionsBlock![0]).toMatch(/request\.resource\.data\.senderUid == request\.auth\.uid/);
    expect(actionsBlock![0]).toMatch(/request\.resource\.data\.playerId == request\.auth\.uid/);
    expect(actionsBlock![0]).toMatch(/request\.resource\.data\.action\.playerId == request\.auth\.uid/);
    expect(actionsBlock![0]).toMatch(/request\.resource\.data\.processed == false/);

    // Spectator hand view must explicitly exclude seated opponents and guard room existence
    expect(rulesText).toMatch(/function isSpectatorHandAllowed\(roomId, playerId\)/);
    expect(rulesText).toMatch(/!\(request\.auth\.uid in seatUids\)/);

    // Non-host live-match seat hijack prevention & hardened spectator/ping rules
    expect(rulesText).toMatch(/resource\.data\.status == 'lobby'/);
    expect(rulesText).toMatch(/next\.size\(\) == prev\.size\(\) \+ added\.size\(\) - removed\.size\(\)/);
    expect(rulesText).toMatch(/isSeatedOnResource\(\)/);

    // Default deny catch-all
    expect(rulesText).toMatch(/match \/\{document=\*\*\}\s*\{\s*allow read, write:\s*if false;\s*\}/);
  });
});

describe('Archidekt SSRF & URL Sanitization Guard', () => {
  it('accepts pure numeric deck IDs and official archidekt.com deck URLs', () => {
    expect(archidektService.extractArchidektDeckId('1234567')).toBe('1234567');
    expect(archidektService.extractArchidektDeckId('  98765  ')).toBe('98765');
    expect(
      archidektService.extractArchidektDeckId('https://archidekt.com/decks/1234567')
    ).toBe('1234567');
    expect(
      archidektService.extractArchidektDeckId(
        'https://www.archidekt.com/decks/456789/aurelia-angels?sort=cmc#top'
      )
    ).toBe('456789');
    expect(
      archidektService.extractArchidektDeckId('http://archidekt.com/decks/42/')
    ).toBe('42');
    expect(
      archidektService.extractArchidektDeckId(
        'https://archidekt.com/decks/28445376/chatterfang_squirrel_stampede'
      )
    ).toBe('28445376');
    expect(
      archidektService.extractArchidektDeckId(
        'https://archidekt.com/decks/29594711/thunderbolts_and_lightning,_very_very_frightening'
      )
    ).toBe('29594711');
    expect(
      archidektService.extractArchidektDeckId(
        'archidekt.com/decks/12345/aurelia,_the_warleader_(v2)'
      )
    ).toBe('12345');
  });

  it('rejects ALL foreign hosts, SSRF targets, path traversals, userinfo smuggling, and non-numeric IDs', () => {
    const maliciousInputs = [
      '',
      '   ',
      'not-a-number',
      '123456789012345', // >12 digits
      '12345/../admin',
      'https://evil.com/decks/12345',
      'https://archidekt.com.evil.com/decks/12345',
      'https://evil.archidekt.com/decks/12345',
      'https://archidekt.com@evil.com/decks/12345',
      'https://user:pass@archidekt.com/decks/12345',
      'https://archidekt.com:8443/decks/12345',
      'https://archidekt.com/decks/../../etc/passwd',
      'https://archidekt.com/decks/12345/../../secret',
      'https://archidekt.com/decks/12345%2e%2e%2fsecret',
      'https://archidekt.com/api/users/1',
      'http://127.0.0.1/decks/12345',
      'http://169.254.169.254/latest/meta-data/',
      'file:///etc/passwd',
      'javascript:alert(1)',
      'https://archidekt.com/decks/12345\\..\\admin',
      'https://archidekt.com/decks/12345\nX-Injected: true',
    ];

    for (const input of maliciousInputs) {
      expect(archidektService.extractArchidektDeckId(input), `Should reject "${input}"`).toBeNull();
    }
  });

  it('accepts valid Archidekt profile URLs and bare usernames while rejecting SSRF, traversal, and query smuggling', () => {
    expect(archidektService.extractArchidektUsername('fdtomlin')).toBe('fdtomlin');
    expect(archidektService.extractArchidektUsername('  bkholler  ')).toBe('bkholler');
    expect(archidektService.extractArchidektUsername('my_user-1')).toBe('my_user-1');
    expect(archidektService.extractArchidektUsername('john.doe')).toBe('john.doe');
    expect(
      archidektService.extractArchidektUsername('https://archidekt.com/u/fdtomlin')
    ).toBe('fdtomlin');
    expect(
      archidektService.extractArchidektUsername('http://www.archidekt.com/u/bkholler/')
    ).toBe('bkholler');
    expect(
      archidektService.extractArchidektUsername('www.archidekt.com/u/bkholler/?sort=updated#top')
    ).toBe('bkholler');
    expect(
      archidektService.extractArchidektUsername('https://archidekt.com/user/test_user')
    ).toBe('test_user');
    expect(
      archidektService.extractArchidektUsername('archidekt.com/users/foo-bar/')
    ).toBe('foo-bar');

    const maliciousProfileInputs = [
      '',
      '   ',
      '.',
      '..',
      '.leadingdot',
      'trailingdot.',
      'a..b',
      'a'.repeat(65),
      'evil.com',
      'www.evil.com',
      'archidekt.com',
      'https://evil.com/u/fdtomlin',
      'https://archidekt.com.evil.com/u/fdtomlin',
      'https://evil.archidekt.com/u/fdtomlin',
      'https://archidekt.com@evil.com/u/fdtomlin',
      'https://user:pass@archidekt.com/u/fdtomlin',
      'https://archidekt.com:8443/u/fdtomlin',
      'https://archidekt.com/decks/12345',
      'https://archidekt.com/api/users/1',
      'https://archidekt.com/u/..',
      'https://archidekt.com/u/.hidden',
      'https://archidekt.com/u/fdtomlin/../../admin',
      'https://archidekt.com/u/fdtomlin%2f..',
      'javascript:alert(1)',
      'file:///etc/passwd',
      '../decks/123',
      'user%2f..',
      'user%2e%2e',
      'user?extra=1',
      'user#fragment',
      'user@host',
      'user name',
      'user\\admin',
      'user\nX-Injected: true',
      'user\u0000',
      '127.0.0.1',
      '169.254.169.254',
    ];

    for (const input of maliciousProfileInputs) {
      expect(
        archidektService.extractArchidektUsername(input),
        `Should reject profile input "${input}"`
      ).toBeNull();
    }
  });

  it('enforces tightly bounded single-deck and profile proxy allowlists in vite.config.ts across BOTH dev and preview servers', () => {
    const viteConfigText = readFileSync(resolve(process.cwd(), 'vite.config.ts'), 'utf8');
    expect(viteConfigText).toContain('configureServer(server)');
    expect(viteConfigText).toContain('configurePreviewServer(server)');
    expect(viteConfigText).toContain(
      "server.middlewares.use('/api/archidekt', archidektProxyGuardMiddleware)"
    );
    expect(viteConfigText).toContain('bypass: bypassDisallowedProxyRequest');
    expect(viteConfigText).toContain('[ALLOWED_ARCHIDEKT_PROFILE_PROXY_KEY]');
    expect(viteConfigText).toContain('[ALLOWED_ARCHIDEKT_DECK_PROXY_KEY]');

    const profileProxyRegex = new RegExp(ALLOWED_ARCHIDEKT_PROFILE_PROXY_KEY);
    const deckProxyRegex = new RegExp(ALLOWED_ARCHIDEKT_DECK_PROXY_KEY);

    const invokeGuard = (method: string, url: string) => {
      const res = {
        statusCode: 200,
        headers: {} as Record<string, string>,
        body: '',
        setHeader(k: string, v: string) {
          this.headers[k] = String(v);
        },
        end(chunk?: string) {
          this.body = chunk ?? '';
        },
      };
      const next = vi.fn();
      archidektProxyGuardMiddleware({ method, url }, res, next);
      return { res, next };
    };

    // Allowed GET / HEAD requests pass middleware, bypass check, and Vite proxy regexes
    const allowedCases: Array<[string, string, 'deck' | 'profile']> = [
      ['GET', '/decks/123456/', 'deck'],
      ['HEAD', '/decks/123456/small', 'deck'],
      ['GET', '/decks/v3/?ownerUsername=fdtomlin&pageSize=50&page=1', 'profile'],
      ['HEAD', '/decks/v3/?ownerUsername=john.doe&pageSize=1&page=10', 'profile'],
    ];
    for (const [method, url, kind] of allowedCases) {
      const { res, next } = invokeGuard(method, url);
      expect(next, `Should allow ${method} ${url}`).toHaveBeenCalledTimes(1);
      expect(res.statusCode).toBe(200);
      expect(isAllowedArchidektProxyUrl(url)).toBe(true);
      expect(bypassDisallowedProxyRequest({ method, url: `/api/archidekt${url}` })).toBeUndefined();
      const targetRegex = kind === 'deck' ? deckProxyRegex : profileProxyRegex;
      expect(targetRegex.test(`/api/archidekt${url}`)).toBe(true);
    }

    // Disallowed methods, traversals, dot-usernames, and extra query params receive 403 and bypass=false
    const blockedCases: Array<[string, string]> = [
      ['POST', '/decks/123456/'],
      ['POST', '/decks/v3/?ownerUsername=fdtomlin&pageSize=50&page=1'],
      ['DELETE', '/decks/123456/'],
      ['GET', '/decks/123456/?extra=1'],
      ['GET', '/decks/v3/?ownerUsername=..&pageSize=50&page=1'],
      ['GET', '/decks/v3/?ownerUsername=.hidden&pageSize=50&page=1'],
      ['GET', '/decks/v3/?ownerUsername=trailing.&pageSize=50&page=1'],
      ['GET', '/decks/v3/?ownerUsername=a..b&pageSize=50&page=1'],
      ['GET', '/decks/v3/?ownerUsername=fdtomlin&pageSize=50&page=1&extra=1'],
      ['GET', '/decks/v3/?ownerUsername=fdtomlin&pageSize=51&page=1'],
      ['GET', '/decks/v3/?ownerUsername=fdtomlin%26evil=1&pageSize=50&page=1'],
      ['GET', '/decks/../../etc/passwd'],
    ];
    for (const [method, url] of blockedCases) {
      const { res, next } = invokeGuard(method, url);
      expect(next, `Should block ${method} ${url}`).not.toHaveBeenCalled();
      expect(res.statusCode, `Should return 403 for ${method} ${url}`).toBe(403);
      expect(bypassDisallowedProxyRequest({ method, url: `/api/archidekt${url}` })).toBe(false);
      if (method === 'GET') {
        expect(profileProxyRegex.test(`/api/archidekt${url}`)).toBe(false);
        expect(deckProxyRegex.test(`/api/archidekt${url}`)).toBe(false);
      }
    }
  });
});

describe('Room Privacy Redaction in Local Dev Sync', () => {
  beforeEach(() => {
    localStore.clear();
  });

  it('supports join-by-code, action intent submission/processing, and host privacy redaction', async () => {
    const hostRes = await authService.signInLocalDev('ben@pod.local');
    const guestRes = await authService.signInLocalDev('alex@pod.local');
    const host = hostRes.user!;
    const guest = guestRes.user!;

    const room = await roomService.createRoom({
      host,
      name: 'Privacy Check Room',
      maxPlayers: 4,
    });
    expect(room.code).toHaveLength(6);

    const joined = await roomService.joinRoomByCode(room.code.toLowerCase(), guest);
    expect(joined.seats).toHaveLength(2);
    expect(joined.seats[1].uid).toBe(guest.uid);

    // Seat deck snapshot allows private deck playback in host-authoritative rooms
    const privateGuestDeck = { ...SAMPLE_DECKS[1], visibility: 'private' as const };
    await roomService.updateSeatDeck(room.id, guest.uid, privateGuestDeck);
    const storedSeatDeck = await roomService.getSeatDeck(room.id, guest.uid);
    expect(storedSeatDeck?.id).toBe(privateGuestDeck.id);
    expect(storedSeatDeck?.visibility).toBe('private');

    const fullState = createGame({
      roomId: room.id,
      players: [
        { id: host.uid, uid: host.uid, name: host.displayName, deck: SAMPLE_DECKS[0] },
        { id: guest.uid, uid: guest.uid, name: guest.displayName, deck: SAMPLE_DECKS[1] },
      ],
      rngSeed: 12345,
    });

    await roomService.publishHostGameState(room.id, fullState);

    let publishedPublicCards: Record<string, { card: { name: string } }> = {};
    const unsubRoom = roomService.subscribeRoom(room.id, (r) => {
      if (r?.publicState) {
        publishedPublicCards = r.publicState.cards;
      }
    });
    unsubRoom();

    // Public state must NOT contain any real card IDs from players' hands or libraries
    const realGuestHandCardId = fullState.zones.hands[guest.uid][0];
    expect(publishedPublicCards[realGuestHandCardId]).toBeUndefined();

    // Host's privateView MUST contain host's 7 hand cards, and NOT the guest's hand
    let hostHandIds: string[] = [];
    const unsubView = roomService.subscribePrivateView(room.id, host.uid, (view) => {
      hostHandIds = view?.handOrder ?? [];
    });
    unsubView();
    expect(hostHandIds).toHaveLength(7);
    expect(hostHandIds).not.toContain(realGuestHandCardId);

    // Non-host submits action intent and host marks it processed
    await roomService.submitPlayerAction(room.id, guest.uid, guest.uid, {
      type: 'KEEP_HAND',
      playerId: guest.uid,
    });

    let capturedIntents: Array<{ id: string; processed: boolean }> = [];
    const unsubActions = roomService.subscribeRoomActions(room.id, (intents) => {
      capturedIntents = intents;
    });
    expect(capturedIntents).toHaveLength(1);
    expect(capturedIntents[0].processed).toBe(false);

    await roomService.markActionProcessed(room.id, capturedIntents[0].id);
    expect(capturedIntents[0].processed).toBe(true);
    unsubActions();
  });

  it('strips revealedCards, activePeeks, and private pendingChoice candidates when merging spectator handOnly views', () => {
    const fullState = createGame({
      roomId: 'room-hand-only',
      players: [
        { id: 'p1', uid: 'p1', name: 'Ben', deck: SAMPLE_DECKS[0] },
        { id: 'p2', uid: 'p2', name: 'Alex', deck: SAMPLE_DECKS[1] },
      ],
      rngSeed: 7777,
    });

    const p1LibCardId = fullState.zones.libraries['p1'][0];
    const p1HandCardId = fullState.zones.hands['p1'][0];
    const p1LibCard = fullState.cards[p1LibCardId];
    const stateWithSecrets = {
      ...fullState,
      activePeeks: [
        {
          id: 'peek-1',
          viewerPlayerId: 'p1',
          targetPlayerId: 'p1',
          zone: 'library' as const,
          count: 1,
          cardInstanceIds: [p1LibCardId],
          revealToAll: false,
          createdAtSequence: 1,
        },
      ],
      pendingChoice: {
        id: 'choice-1',
        kind: 'scry' as const,
        playerId: 'p1',
        prompt: 'Scry 1',
        options: [
          {
            id: p1LibCardId,
            label: p1LibCard.card.name,
            instanceId: p1LibCardId,
          },
        ],
        candidateInstanceIds: [p1LibCardId],
        minSelections: 0,
        maxSelections: 1,
      },
    };

    const { publicState, privateViews } = redactGameStateForPublic(stateWithSecrets);
    const p1View = privateViews['p1'];

    // Full merge for the actual seated player restores peeks + library revealed cards
    const playerMerged = mergePrivateView(publicState, p1View);
    expect(playerMerged.cards[p1HandCardId]).toBeDefined();
    expect(playerMerged.cards[p1LibCardId]).toBeDefined();
    expect(playerMerged.activePeeks?.[0]?.cardInstanceIds).toEqual([p1LibCardId]);
    expect(playerMerged.pendingChoice?.candidateInstanceIds).toEqual([p1LibCardId]);

    // Spectator handOnly merge reveals ONLY hand cards and NEVER leaks private peeks / scry candidates
    const spectatorMerged = mergePrivateView(publicState, p1View, { handOnly: true });
    expect(spectatorMerged.cards[p1HandCardId]).toBeDefined();
    expect(spectatorMerged.zones.hands['p1']).toEqual(p1View.handOrder);
    expect(spectatorMerged.cards[p1LibCardId]).toBeUndefined();
    expect(spectatorMerged.activePeeks?.[0]?.cardInstanceIds).toEqual([]);
    expect(spectatorMerged.pendingChoice?.candidateInstanceIds).toBeUndefined();
    expect(spectatorMerged.pendingChoice?.options[0]?.label).toBe('Hidden Option 1');
  });

  it('rejects room action intents whose playerId is not in the live GameState players list', async () => {
    const hostRes = await authService.signInLocalDev('ben@pod.local');
    const host = hostRes.user!;
    const room = await roomService.createRoom({ host, name: 'Auth Check', maxPlayers: 4 });
    const fullState = createGame({
      roomId: room.id,
      players: [{ id: host.uid, uid: host.uid, name: host.displayName, deck: SAMPLE_DECKS[0] }],
      rngSeed: 101,
    });
    const ghostRoom = {
      ...room,
      seats: [
        ...room.seats,
        {
          seatIndex: 1,
          playerId: 'ghost-seat',
          uid: 'ghost-seat',
          displayName: 'Ghost',
          isBot: false,
          ready: true,
          connected: true,
        },
      ],
    };
    const check = validateRoomActionIntent(
      ghostRoom,
      {
        id: 'intent-ghost',
        roomId: room.id,
        senderUid: 'ghost-seat',
        playerId: 'ghost-seat',
        action: { type: 'PASS_PRIORITY', playerId: 'ghost-seat' },
        createdAt: new Date().toISOString(),
        processed: false,
      },
      fullState,
    );
    expect(check.ok).toBe(false);
  });
});
