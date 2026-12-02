// Candidate public Nostr relays: Trystero 0.27 defaults (@trystero-p2p/nostr) plus a few large public relays.
export const TRYSTERO_DEFAULTS = [
  'wss://bucket.coracle.social',
  'wss://fanfares.nostr1.com',
  'wss://no.str.cr',
  'wss://nostr-01.yakihonne.com',
  'wss://nostr-pub.wellorder.net',
  'wss://nostr.azzamo.net',
  'wss://nostr.chaima.info',
  'wss://nostr.data.haus',
  'wss://nostr.hifish.org',
  'wss://nostr.liberty.fans',
  'wss://nostr.overmind.lol',
  'wss://nostr.sathoarder.com',
  'wss://nostrelay.circum.space',
  'wss://relay.angor.io',
  'wss://relay.ditto.pub',
  'wss://relay.dwadziesciajeden.pl',
  'wss://relay.fundstr.me',
  'wss://relay.guggero.org',
  'wss://relay.masize.com',
  'wss://relay.minibolt.info',
  'wss://relay.mostro.network',
  'wss://relay.nostr.com',
  'wss://relay.nostr.net',
  'wss://relay.nostrhub.fr',
  'wss://relay.notoshi.win',
  'wss://relay.primal.net',
  'wss://relay.snort.social',
  'wss://relay.wavlake.com',
  'wss://soloco.nl',
  'wss://yabu.me',
];

export const EXTRA = ['wss://relay.damus.io', 'wss://nos.lol', 'wss://relay.nostr.band', 'wss://nostr.mom', 'wss://offchain.pub', 'wss://nostr.oxtr.dev'];

export const CANDIDATES = [...TRYSTERO_DEFAULTS, ...EXTRA];
