/** Default Local Dev Mode whitelisted pod accounts (used when Firebase is not configured). */
export interface LocalDevWhitelistEntry {
  uid: string;
  email: string;
  displayName: string;
}

export const LOCAL_DEV_WHITELIST: LocalDevWhitelistEntry[] = [
  {
    uid: 'local-ben',
    email: 'ben@pod.local',
    displayName: 'Ben',
  },
  {
    uid: 'local-alex',
    email: 'alex@pod.local',
    displayName: 'Alex',
  },
  {
    uid: 'local-sam',
    email: 'sam@pod.local',
    displayName: 'Sam',
  },
  {
    uid: 'local-jordan',
    email: 'jordan@pod.local',
    displayName: 'Jordan',
  },
  {
    uid: 'local-taylor',
    email: 'taylor@pod.local',
    displayName: 'Taylor',
  },
];
