export const CHANNELS = {
  appInfo: 'app:info',
  appDiagnostics: 'app:diagnostics',
  appOpenDataFolder: 'app:open-data-folder',
  appOpenExternal: 'app:open-external',
  appQuit: 'app:quit',
  /** Main to renderer: a validated `statocyst://` deep link (TrackDeepLink). */
  appDeepLink: 'app:deep-link',
  /** Renderer to main: the deep-link listener is attached; flush any link that arrived during startup. */
  appDeepLinkReady: 'app:deep-link-ready',

  libraryPickFiles: 'library:pick-files',
  libraryPickFolder: 'library:pick-folder',
  libraryImportPaths: 'library:import-paths',
  libraryImportDemo: 'library:import-demo',
  libraryList: 'library:list',
  libraryStats: 'library:stats',
  libraryRemove: 'library:remove',
  libraryGetLyrics: 'library:get-lyrics',
  libraryChanged: 'library:changed',
  libraryImportProgress: 'library:import-progress',
  libraryImportCancel: 'library:import-cancel',

  playbackGetSnapshot: 'playback:get-snapshot',
  playbackGetQueue: 'playback:get-queue',
  playbackCommand: 'playback:command',
  playbackEvent: 'playback:event',

  engineLoad: 'engine:load',
  engineCommand: 'engine:command',
  engineEvent: 'engine:event',

  settingsGet: 'settings:get',
  settingsUpdate: 'settings:update',

  jellyfinListServers: 'jellyfin:list-servers',
  jellyfinAddServer: 'jellyfin:add-server',
  jellyfinLogin: 'jellyfin:login',
  jellyfinLogout: 'jellyfin:logout',
  jellyfinRemoveServer: 'jellyfin:remove-server',
  jellyfinSync: 'jellyfin:sync',
  jellyfinQuickConnectInitiate: 'jellyfin:quick-connect-initiate',
  jellyfinQuickConnectPoll: 'jellyfin:quick-connect-poll',
  jellyfinQuickConnectLogin: 'jellyfin:quick-connect-login',
  jellyfinEncryptionAvailable: 'jellyfin:encryption-available',

  relayPair: 'relay:pair',
  relayStatus: 'relay:status',
  relayUnpair: 'relay:unpair',
  relayShareCreate: 'relay:share-create',
  relayShareList: 'relay:share-list',
  relayShareDelete: 'relay:share-delete',

  podcastListFeeds: 'podcast:list-feeds',
  podcastAddFeed: 'podcast:add-feed',
  podcastUpdateFeed: 'podcast:update-feed',
  podcastRemoveFeed: 'podcast:remove-feed',
  podcastRefresh: 'podcast:refresh',
  podcastListEpisodes: 'podcast:list-episodes',
  podcastGetEpisode: 'podcast:get-episode',
  podcastGetChapters: 'podcast:get-chapters',
  podcastGetTranscript: 'podcast:get-transcript',
  podcastSetPlayed: 'podcast:set-played',
  podcastSearchDirectory: 'podcast:search-directory',
  podcastCacheArtwork: 'podcast:cache-artwork',
  podcastDiscover: 'podcast:discover',
  podcastDirectoryStatus: 'podcast:directory-status',
  podcastSetDirectoryCredentials: 'podcast:set-directory-credentials',
  podcastClearDirectoryCredentials: 'podcast:clear-directory-credentials',
  podcastImportOpml: 'podcast:import-opml',
  podcastExportOpml: 'podcast:export-opml',
  podcastChanged: 'podcast:changed',

  downloadAdd: 'download:add',
  downloadRemove: 'download:remove',
  downloadList: 'download:list',
  downloadStats: 'download:stats',
  downloadProgress: 'download:progress',

  cacheStats: 'cache:stats',
  cacheClear: 'cache:clear',
  cacheReconcile: 'cache:reconcile',

  appHealth: 'app:health',
  appExportSupportBundle: 'app:export-support-bundle',
} as const;

export const IPC_COMMAND_LIMIT = 64;
export const IPC_IMPORT_PATH_LIMIT = 10_000;
