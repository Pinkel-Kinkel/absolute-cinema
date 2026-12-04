import { useStore } from './store';
import type { Lang } from './types';

const he = {
  home: 'בית', movies: 'סרטים', series: 'סדרות', anime: 'אנימה', myList: 'הרשימה שלי', diary: 'יומן צפייה',
  search: 'חיפוש', settings: 'הגדרות',
  play: 'צפייה', resume: 'המשך צפייה', moreInfo: 'פרטים', addList: 'לרשימה', inList: 'ברשימה', trailer: 'טריילר',
  continueWatching: 'להמשיך לצפות', forYou: 'מומלץ במיוחד בשבילך', becauseYouLiked: 'כי אהבת את', becauseYouWatched: 'כי צפית ב',
  trendingMovies: 'סרטים חמים השבוע', trendingSeries: 'סדרות חמות השבוע', topMovies: 'הסרטים הכי מדורגים',
  topSeries: 'הסדרות הכי מדורגות', popularAnime: 'אנימה פופולרית', animeMovies: 'סרטי אנימה', newReleases: 'חדש',
  popularMovies: 'סרטים פופולריים', popularSeries: 'סדרות פופולריות',
  searchPlaceholder: 'סרט, סדרה, שחקן…', noResults: 'לא נמצא דבר', showingFor: 'מציג תוצאות עבור', searchInstead: 'לחפש בדיוק את',
  didYouMean: 'אולי התכוונת ל', recentSearches: 'חיפושים אחרונים', topSearches: 'הכי מחפשים',
  season: 'עונה', episode: 'פרק', episodes: 'פרקים', cast: 'שחקנים', director: 'במאי', similar: 'עוד כמו זה',
  match: 'התאמה', min: 'דק׳', like: 'אהבתי', love: 'מת על זה', dislike: 'לא בשבילי', watched: 'נצפה', markWatched: 'סמן כנצפה',
  sources: 'בחר מקור', quality: 'איכות', audio: 'שמע', subtitles: 'כתוביות', off: 'כבוי', hebrew: 'עברית', english: 'אנגלית', japanese: 'יפנית',
  original: 'מקורי', synced: 'מסונכרן', subSync: 'סנכרון', subSize: 'גודל', earlier: 'מוקדם יותר', later: 'מאוחר יותר',
  noStreams: 'לא נמצאו מקורות לצפייה', noAddons: 'עוד לא הוספת תוסף מקורות', addAddonHint: 'הוסף תוסף בהגדרות כדי לצפות',
  goSettings: 'להגדרות', loading: 'טוען…', loadingSources: 'מחפש מקורות…', otherSources: 'מקורות נוספים',
  dubbed: 'מדובב', dual: 'שמע כפול', notPlayable: 'לא ניתן לנגן בדפדפן', nextEpisode: 'הפרק הבא', back: 'חזרה',
  language: 'שפה', languageHint: 'שמות, תיאורים ופוסטרים יוצגו בשפה שנבחרה',
  keys: 'מפתחות', tmdbKey: 'מפתח TMDB', tmdbHint: 'פוסטרים ותיאורים בעברית לכל הסרטים. חינם, ב-themoviedb.org ← הגדרות ← API',
  omdbKey: 'מפתח OMDb', omdbHint: 'דירוג IMDb ו-Metacritic. חינם, ב-omdbapi.com/apikey.aspx',
  mdblistKey: 'מפתח MDBList', mdblistHint: 'דירוג Rotten Tomatoes ו-IMDb על כל פוסטר. חינם, ב-mdblist.com ← Preferences ← API',
  addons: 'תוספים', addonUrl: 'כתובת manifest של תוסף', install: 'התקן', remove: 'הסר', addonAdded: 'התוסף נוסף',
  addonFailed: 'לא הצלחתי לקרוא את התוסף. בדוק את הכתובת', playback: 'ניגון', autoplayNext: 'לעבור לפרק הבא אוטומטית',
  preferredSub: 'כתוביות ברירת מחדל', animeAudio: 'שמע באנימה', saved: 'נשמר',
  diaryEmpty: 'עוד לא צפית בכלום החודש', thisMonth: 'החודש', titlesWatched: 'צפיות', hoursWatched: 'שעות',
  emptyList: 'הרשימה ריקה. לחץ על + בכל סרט או סדרה כדי לשמור לאחר כך', all: 'הכל', remove2: 'הסר',
  error: 'משהו השתבש. נסה שוב', retry: 'נסה שוב', genres: 'ז׳אנרים', seasons: 'עונות', of: 'מתוך',
  playError: 'המקור הזה לא נפתח בדפדפן. נסה מקור אחר', tryAnother: 'מקור אחר',
  rated: 'דירוג', today: 'היום', allSeasons: 'כל העונות', hebrewNoKey: 'בלי מפתח TMDB השמות והתיאורים בעברית מגיעים מוויקיפדיה, והפוסטרים באנגלית',
  minutesLeft: 'דק׳ נותרו', startOver: 'מההתחלה', resumeFrom: 'להמשיך מ־', removeFromRow: 'הסר מהשורה',
  installedAddons: 'תוספים מותקנים', subtitlesOnly: 'כתוביות', streamsAddon: 'מקורות צפייה', metaAddon: 'מידע',
  speed: 'מהירות', fullscreen: 'מסך מלא', mute: 'השתק', noSubs: 'אין כתוביות בשפה הזו',
  watchedOn: 'נצפה ב', recommendedReason: 'בגלל', save: 'שמור', dubSubs: 'לפי הדיבוב', nextInSeries: 'הסרט הבא בסדרה', inTheSeries: 'סדרת הסרטים', nextFilm: 'הבא', thisFilm: 'הסרט הזה',
  loadFindingSources: 'מחפש מקורות…', loadConnecting: 'מתחבר למשתתפים…', loadPeers: 'מוריד מ-', loadStarting: 'טוען…',
  torrentsTab: 'טורנטים', torrentSettingHint: 'מקורות טורנט מתנגנים ישר מעמוד הסרט. כאן פותחים magnet או קובץ ‎.torrent בעצמך (אפשר גם להדביק או לגרור לכל מקום באפליקציה)', dropToPlay: 'שחרר כדי לנגן', torrentContinue: 'להמשיך לצפות',
  imdbNew: 'חדש', subFromFile: 'טעינת כתוביות מקובץ…', torrentPlayer: 'נגן טורנטים', torrentHint: 'מדביקים קישור magnet או בוחרים קובץ ‎.torrent, ובוחרים קובץ וידאו מתוכו. הסרט מתחיל לפני שהוא מסתיים לרדת.', torrentMagnet: 'קישור magnet', torrentFile: 'קובץ ‎.torrent', torrentOpen: 'פתיחה', torrentOpening: 'מתחבר למשתתפים ומוריד את רשימת הקבצים…', torrentFiles: 'קבצים', torrentPlay: 'ניגון', torrentNotBrowser: 'ייתכן שלא יתנגן בדפדפן (MKV/AVI)', torrentRecent: 'נפתחו לאחרונה', torrentFailed: 'לא הצלחתי לפתוח. בדוק את הקישור, או שאין כרגע משתתפים', torrentComputerOnly: 'נגן הטורנטים עובד מהמחשב (כמו שרת ההזרמה של Stremio)',
  subVersions: 'גרסאות', subVersionDefault: 'הגרסה המומלצת', subMatchesFile: 'מתאים לקובץ', subAutoSynced: 'סונכרן אוטומטית', subReset: 'איפוס',
  freeFilms: 'חינם וחוקי · נחלת הכלל', freeFilmsSub: 'מנוגן ב-BitTorrent', engineStats: 'מנוע BitTorrent', peers: 'משתתפים', webSeeds: 'מקורות אינטרנט', speed2: 'מהירות', downloaded: 'הורד', pieces: 'חלקי הקובץ', connecting: 'מתחבר לרשת…',
  watchTogether: 'צפייה משותפת', partyHint: 'פותחים חדר ושולחים לחבר את הקוד. כל אחד צופה מהמכשיר שלו, והניגון, העצירה והקפיצות מסונכרנים.', partyCreate: 'פתיחת חדר', partyCode: 'קוד חדר', partyJoin: 'הצטרפות', partyShare: 'הקוד לחבר:', copy: 'העתק', copied: 'הועתק', partyLeave: 'יציאה מהחדר', partyLeft: 'יצאת מהחדר', partyJoined: 'הצטרפת לחדר', partyNotFound: 'לא נמצא חדר עם הקוד הזה', partyFailed: 'לא הצלחתי לפתוח חדר. נסה שוב', partyClosed: 'החדר נסגר', partyPaused: 'עצר/ה',
  whoIsWatching: 'מי צופה?', manageProfiles: 'ניהול פרופילים', addProfile: 'הוספת פרופיל', editProfile: 'עריכת פרופיל', done: 'סיום',
  changePhoto: 'החלפת תמונה', removePhoto: 'הסרת התמונה', profileName: 'שם', deleteProfile: 'מחיקה', deleteProfileConfirm: 'למחוק את הפרופיל וכל ההיסטוריה שלו?',
  switchProfile: 'החלפת פרופיל', profiles: 'פרופילים', profilesHint: 'לכל פרופיל רשימה, היסטוריה, המלצות והגדרות משלו',
  statTitles: 'כותרים', statViews: 'צפיות', statList: 'ברשימה', statLikes: 'אהבתי',
  secProfile: 'פרופיל', secBrand: 'מיתוג', brandName: 'שם האפליקציה', brandNameHint: 'מופיע בסרגל העליון ובכותרת הלשונית', brandLogo: 'לוגו', brandLogoHint: 'תמונה מרובעת נראית הכי טוב. היא נשמרת אצלך', brandUpload: 'העלה תמונה', brandReset: 'ברירת מחדל', brandColor: 'צבע השם', brandFont: 'גופן השם', colorGradient: 'מעבר', colorWhite: 'לבן', colorAccent: 'אדום', colorGold: 'זהב', fontSans: 'רגיל', fontSerif: 'קלאסי', fontMono: 'מכונת כתיבה', brandPreview: 'תצוגה מקדימה', secLanguage: 'שפה ותצוגה', secPlayback: 'ניגון', secSubtitles: 'כתוביות', secAddons: 'תוספים', secServices: 'שירותים מחוברים',
  secImport: 'ייבוא היסטוריה', secData: 'נתונים', secShortcuts: 'קיצורי מקלדת', secAbout: 'אודות',
  reduceMotion: 'פחות אנימציות', reduceMotionHint: 'מעברים שקטים יותר, למכשירים חלשים', defaultQuality: 'איכות התחלתית', defaultQualityHint: 'הנגן מתחיל באיכות הזו ועובר למקור אחר באותה איכות אם צריך',
  animeAudioHint: 'לסדרות חדשות; בכל סדרה נשמרת הבחירה שלה', subColor: 'צבע', white: 'לבן', yellow: 'צהוב', subBackground: 'רקע מאחורי הטקסט', subPreviewText: 'ככה ייראו הכתוביות בזמן הצפייה',
  backup: 'גיבוי', backupHint: 'כל הפרופילים, ההיסטוריה וההגדרות בקובץ אחד', exportBackup: 'הורדת גיבוי', restoreBackup: 'שחזור', restoreConfirm: 'לשחזר? המידע הנוכחי יוחלף',
  clearHistory: 'ניקוי היסטוריה', clearHistoryHint: 'מוחק את ההיסטוריה ויומן הצפייה של הפרופיל הזה', clearHistoryConfirm: 'למחוק את ההיסטוריה ויומן הצפייה של הפרופיל הזה?', clear: 'ניקוי',
  clearCache: 'ניקוי מטמון', clearCacheHint: 'שמות, פוסטרים ודירוגים שנשמרו במכשיר ייטענו מחדש',
  kbPlay: 'ניגון / השהיה', kbSeek: '10 שניות אחורה / קדימה', kbVolume: 'עוצמת קול', kbFull: 'מסך מלא', kbMute: 'השתקה', kbSubs: 'כתוביות', kbSync: 'הזזת כתוביות', kbNext: 'הפרק הבא', kbBack: 'חזרה',
  aboutText: 'מידע: Cinemeta, TMDB, Wikidata וויקיפדיה. כתוביות: OpenSubtitles ותוספים שהתקנת.',
  slowSource: 'המקור נטען לאט, עובר למקור הבא', syncedExact: 'הכתובית תואמת בדיוק לקובץ הזה', syncedAuto: 'סונכרנה אוטומטית לפי כתובית תואמת', asActor: 'כשחקן', asDirector: 'כבמאי',
  importTitle: 'ייבוא היסטוריית צפייה', importHint: 'מה שראית ואהבת ב-Netflix וב-Stremio נכנס להיסטוריה, ליומן הצפייה ולהמלצות.',
  netflixHow1: 'כל מה שראית: ב-', netflixHow2: 'לוחצים "הורד הכל" ובוחרים את הקובץ. כדי לכלול גם לייקים (👍 ו-👍👍): מבקשים את כל המידע ב-',
  netflixHow3: 'ומעלים מהקובץ שמגיע את ViewingActivity.csv ואת Ratings.csv.', chooseFiles: 'בחר קבצים', profile: 'פרופיל',
  stremioHow: 'המייל והסיסמה של Stremio משמשים פעם אחת לקריאת הספרייה, ולא נשמרים.', importBtn: 'ייבא', importing: 'מייבא…',
  importWatches: 'צפיות', importTitles: 'כותרים', importLikes: 'דירוגים', importMissing: 'שמות שלא זוהו',
  importNoRatings: 'בקובץ הזה אין לייקים: Netflix לא מכניסה אותם להיסטוריית הצפייה. כדי לקבל אותם: חשבון ← "הורדת המידע האישי שלך". אחרי כמה ימים יגיע קובץ ZIP; גרור אותו (או את Ratings.csv שבתוכו) לכאן.', importZipHint: 'אפשר לגרור גם את קובץ ה-ZIP המלא מ-Netflix', importStremioHistory: 'היסטוריית צפייה מ-Stremio',
  importFailed: 'הייבוא נכשל. נסה שוב', importUnknownFile: 'קובץ לא מוכר', stremioLoginFailed: 'המייל או הסיסמה של Stremio לא נכונים', foundTorrents1: 'נמצאו', foundTorrents2: 'מקורות, וכולם קישורי טורנט', torrentsHint: 'האפליקציה מנגנת רק קישורי וידאו ישירים, ולכן אין כאן מה לנגן.', builtIn: 'מובנה · כתוביות בעברית',
  discoverType: 'סוג', discoverCatalog: 'קטלוג', discoverGenre: 'ז׳אנר', discoverCollections: 'אוספים',
  discoverForYou: 'מומלץ בשבילך', discoverPopular: 'פופולרי', discoverNew: 'חדש', discoverTopRated: 'הכי מדורג בכל הזמנים',
  discoverFreeClassics: 'קלאסיקות בחינם', discoverAllGenres: 'כל הז׳אנרים', discoverFilters: 'מסנני קטלוג',
  discoverYear: 'שנה', discoverAllYears: 'כל השנים', discoverClearFilters: 'נקה מסננים',
  discoverEmpty: 'לא נמצאו תוצאות למסננים האלה', discoverAddonCatalogs: 'מהתוספים שלך', discoverBuiltIn: 'מובנה',
  subPosition: 'מיקום', subLower: 'נמוך יותר', subHigher: 'גבוה יותר', subLoadFailed: 'לא הצלחתי לטעון את הכתובית — לחץ שוב לניסיון נוסף',
  noAudioInBrowser: 'ללא שמע בדפדפן', audioRemuxing: 'ממיר שמע לניגון בדפדפן…', audioSwitchFailed: 'לא הצלחתי להחליף פס קול', switchingSource: 'עובר למקור אחר…',
  secHome: 'לוח הבית', spotlightShow: 'הצג Spotlight', spotlightShowHint: 'באנר מתחלף בראש דף הבית מהקטלוגים שבחרת',
  spotlightCatalogs: 'קטלוגים ל-Spotlight', spotlightCatalogsHint: 'עד 3 קטלוגים שמתחלפים בבאנר הראשי (2 כותרים מכל אחד)',
  spotlightRows: 'הצג את השורות שלהם בבית', spotlightRowsHint: 'מוסיף בדף הבית שורה לכל קטלוג שנבחר ל-Spotlight',
  spotlightPreview: 'תצוגה מקדימה', spotlightSearch: 'חיפוש קטלוג או תוסף…', spotlightDefault: 'ברירת מחדל',
  spotlightSelected: 'נבחרו', spotlightRemoveToAdd: 'הסר אחד כדי להוסיף', spotlightTitlesCount: 'כותרים',
  spotlightCatalogsCount: 'קטלוגים', spotlightPickHint: 'בחר עד 3 קטלוגים מהרשימה למטה',
  spotlightEmptySearch: 'לא נמצאו קטלוגים תואמים', spotlightOff: 'כבוי', spotlightNoPreview: 'אין כותרים עם רקע זמין בקטלוגים שנבחרו',
  secStremio: 'חשבון Stremio', stremioAccountHint: 'סנכרן תוספים, רשימה, התקדמות צפייה ולייקים בין כל המכשירים שלך',
  stremioEmail: 'אימייל', stremioPassword: 'סיסמה', stremioSignIn: 'התחבר', stremioSigningIn: 'מתחבר…',
  stremioPasswordNote: 'הסיסמה משמשת להתחברות בלבד ואינה נשמרת',
  stremioSyncedPrefix: 'מסונכרן', stremioSyncing: 'מסנכרן…', stremioSyncNow: 'סנכרן עכשיו', stremioSignOut: 'התנתק',
  stremioSignedIn: 'מחובר ל-Stremio', stremioSignedOut: 'התנתקת מחשבון Stremio',
  stremioSyncDone: 'הסנכרון הושלם', stremioSyncFailed: 'הסנכרון נכשל. נסה שוב',
  stremioSessionExpired: 'פג תוקף החיבור ל-Stremio — יש להתחבר מחדש',
  stremioAddonsCount: 'תוספים', stremioLibraryCount: 'בספרייה',
  stremioWelcomeTitle: 'חבר את חשבון ה-Stremio שלך',
  stremioWelcomeDesc: 'התוספים, הרשימה, היסטוריית הצפייה והלייקים שלך יסתנכרנו אוטומטית בין המחשב, הטלפון והטלוויזיה.',
  stremioWelcomeDismiss: 'לא עכשיו',
};

type Dict = typeof he;

const en: Dict = {
  home: 'Home', movies: 'Movies', series: 'Series', anime: 'Anime', myList: 'My List', diary: 'Diary',
  search: 'Search', settings: 'Settings',
  play: 'Play', resume: 'Resume', moreInfo: 'More info', addList: 'My List', inList: 'In My List', trailer: 'Trailer',
  continueWatching: 'Continue Watching', forYou: 'Top Picks for You', becauseYouLiked: 'Because you liked', becauseYouWatched: 'Because you watched',
  trendingMovies: 'Trending Movies', trendingSeries: 'Trending Series', topMovies: 'Top Rated Movies',
  topSeries: 'Top Rated Series', popularAnime: 'Popular Anime', animeMovies: 'Anime Movies', newReleases: 'New',
  popularMovies: 'Popular Movies', popularSeries: 'Popular Series',
  searchPlaceholder: 'Movies, series, people…', noResults: 'Nothing found', showingFor: 'Showing results for', searchInstead: 'Search instead for',
  didYouMean: 'Did you mean', recentSearches: 'Recent searches', topSearches: 'Popular searches',
  season: 'Season', episode: 'Episode', episodes: 'Episodes', cast: 'Cast', director: 'Director', similar: 'More Like This',
  match: 'Match', min: 'min', like: 'I like this', love: 'Love this!', dislike: 'Not for me', watched: 'Watched', markWatched: 'Mark as watched',
  sources: 'Choose a source', quality: 'Quality', audio: 'Audio', subtitles: 'Subtitles', off: 'Off', hebrew: 'Hebrew', english: 'English', japanese: 'Japanese',
  original: 'Original', synced: 'In sync', subSync: 'Sync', subSize: 'Size', earlier: 'Earlier', later: 'Later',
  noStreams: 'No sources found', noAddons: "You haven't added a source addon yet", addAddonHint: 'Add an addon in Settings to watch',
  goSettings: 'Settings', loading: 'Loading…', loadingSources: 'Finding sources…', otherSources: 'More sources',
  dubbed: 'Dubbed', dual: 'Dual audio', notPlayable: "Can't play in the browser", nextEpisode: 'Next episode', back: 'Back',
  language: 'Language', languageHint: 'Titles, descriptions and posters appear in this language',
  keys: 'Keys', tmdbKey: 'TMDB key', tmdbHint: 'Localized posters and descriptions. Free at themoviedb.org → Settings → API',
  omdbKey: 'OMDb key', omdbHint: 'IMDb and Metacritic scores. Free at omdbapi.com/apikey.aspx',
  mdblistKey: 'MDBList key', mdblistHint: 'Rotten Tomatoes and IMDb on every poster. Free at mdblist.com → Preferences → API',
  addons: 'Addons', addonUrl: 'Addon manifest URL', install: 'Install', remove: 'Remove', addonAdded: 'Addon added',
  addonFailed: "Couldn't read that addon. Check the URL", playback: 'Playback', autoplayNext: 'Play the next episode automatically',
  preferredSub: 'Default subtitles', animeAudio: 'Anime audio', saved: 'Saved',
  diaryEmpty: 'Nothing watched this month yet', thisMonth: 'This month', titlesWatched: 'Watched', hoursWatched: 'Hours',
  emptyList: 'Your list is empty. Press + on any title to save it for later', all: 'All', remove2: 'Remove',
  error: 'Something went wrong. Try again', retry: 'Retry', genres: 'Genres', seasons: 'Seasons', of: 'of',
  playError: "This source won't open in the browser. Try another one", tryAnother: 'Another source',
  rated: 'Rating', today: 'Today', allSeasons: 'All seasons', hebrewNoKey: 'Without a TMDB key, Hebrew titles come from Wikipedia and posters stay in English',
  minutesLeft: 'min left', startOver: 'Start over', resumeFrom: 'Resume from ', removeFromRow: 'Remove from row',
  installedAddons: 'Installed addons', subtitlesOnly: 'Subtitles', streamsAddon: 'Streams', metaAddon: 'Metadata',
  speed: 'Speed', fullscreen: 'Full screen', mute: 'Mute', noSubs: 'No subtitles in this language',
  watchedOn: 'Watched on', recommendedReason: 'Because', save: 'Save', dubSubs: 'Matches the dub', nextInSeries: 'Next in the series', inTheSeries: 'Film series', nextFilm: 'Next', thisFilm: 'This film',
  loadFindingSources: 'Finding sources…', loadConnecting: 'Connecting to peers…', loadPeers: 'Peers:', loadStarting: 'Loading…',
  torrentsTab: 'Torrents', torrentSettingHint: 'Torrent sources play straight from a title page. Here you open a magnet or .torrent yourself (you can also paste or drop anywhere in the app)', dropToPlay: 'Drop to play', torrentContinue: 'Continue watching',
  imdbNew: 'New', subFromFile: 'Load subtitles from a file…', torrentPlayer: 'Torrent player', torrentHint: 'Paste a magnet link or choose a .torrent file, then pick a video inside it. It starts before it finishes downloading.', torrentMagnet: 'Magnet link', torrentFile: '.torrent file', torrentOpen: 'Open', torrentOpening: 'Connecting to peers and fetching the file list…', torrentFiles: 'Files', torrentPlay: 'Play', torrentNotBrowser: 'May not play in a browser (MKV/AVI)', torrentRecent: 'Recently opened', torrentFailed: "Couldn't open it. Check the link, or there are no peers right now", torrentComputerOnly: "The torrent player runs from the computer (like Stremio's streaming server)",
  subVersions: 'Versions', subVersionDefault: 'Recommended version', subMatchesFile: 'Matches this file', subAutoSynced: 'Synced automatically', subReset: 'Reset',
  freeFilms: 'Free & legal · Public domain', freeFilmsSub: 'streamed over BitTorrent', engineStats: 'BitTorrent engine', peers: 'Peers', webSeeds: 'Web seeds', speed2: 'Speed', downloaded: 'Downloaded', pieces: 'File pieces', connecting: 'Connecting to the swarm…',
  watchTogether: 'Watch together', partyHint: 'Open a room and send your friend the code. Everyone watches on their own device; play, pause and jumps stay in sync.', partyCreate: 'Open a room', partyCode: 'Room code', partyJoin: 'Join', partyShare: 'Code for your friend:', copy: 'Copy', copied: 'Copied', partyLeave: 'Leave the room', partyLeft: 'You left the room', partyJoined: 'You joined the room', partyNotFound: 'No room with that code', partyFailed: "Couldn't open a room. Try again", partyClosed: 'The room was closed', partyPaused: 'paused',
  whoIsWatching: "Who's watching?", manageProfiles: 'Manage profiles', addProfile: 'Add profile', editProfile: 'Edit profile', done: 'Done',
  changePhoto: 'Change picture', removePhoto: 'Remove picture', profileName: 'Name', deleteProfile: 'Delete', deleteProfileConfirm: 'Delete this profile and all its history?',
  switchProfile: 'Switch profile', profiles: 'Profiles', profilesHint: 'each profile has its own list, history, recommendations and settings',
  statTitles: 'titles', statViews: 'views', statList: 'in list', statLikes: 'liked',
  secProfile: 'Profile', secBrand: 'Branding', brandName: 'App name', brandNameHint: 'Shown in the top bar and the tab title', brandLogo: 'Logo', brandLogoHint: 'A square image looks best. It stays on this computer', brandUpload: 'Upload image', brandReset: 'Default', brandColor: 'Name color', brandFont: 'Name font', colorGradient: 'Gradient', colorWhite: 'White', colorAccent: 'Red', colorGold: 'Gold', fontSans: 'Regular', fontSerif: 'Classic', fontMono: 'Typewriter', brandPreview: 'Preview', secLanguage: 'Language & display', secPlayback: 'Playback', secSubtitles: 'Subtitles', secAddons: 'Addons', secServices: 'Connected services',
  secImport: 'Import history', secData: 'Data', secShortcuts: 'Keyboard shortcuts', secAbout: 'About',
  reduceMotion: 'Reduce motion', reduceMotionHint: 'Calmer transitions, for slower devices', defaultQuality: 'Starting quality', defaultQualityHint: 'Playback starts at this quality and falls back to another source of the same quality when needed',
  animeAudioHint: 'For new series; each series remembers its own choice', subColor: 'Colour', white: 'White', yellow: 'Yellow', subBackground: 'Background behind the text', subPreviewText: 'This is how subtitles will look',
  backup: 'Backup', backupHint: 'All profiles, history and settings in one file', exportBackup: 'Download backup', restoreBackup: 'Restore', restoreConfirm: 'Restore? Current data will be replaced',
  clearHistory: 'Clear history', clearHistoryHint: "Deletes this profile's history and diary", clearHistoryConfirm: "Delete this profile's history and diary?", clear: 'Clear',
  clearCache: 'Clear cache', clearCacheHint: 'Names, posters and ratings saved on this device will reload',
  kbPlay: 'Play / pause', kbSeek: 'Back / forward 10 s', kbVolume: 'Volume', kbFull: 'Full screen', kbMute: 'Mute', kbSubs: 'Subtitles', kbSync: 'Shift subtitles', kbNext: 'Next episode', kbBack: 'Back',
  aboutText: 'Data: Cinemeta, TMDB, Wikidata and Wikipedia. Subtitles: OpenSubtitles and your addons.',
  slowSource: 'This source is slow, switching to the next one', syncedExact: 'This subtitle matches this exact file', syncedAuto: 'Synced automatically to a matching subtitle', asActor: 'Acting', asDirector: 'Directing',
  importTitle: 'Import watch history', importHint: 'What you watched and liked on Netflix and Stremio goes into history, the diary and recommendations.',
  netflixHow1: 'Everything you watched: at', netflixHow2: 'press "Download all" and choose the file. To include likes (👍 and 👍👍): request your data at',
  netflixHow3: 'and upload ViewingActivity.csv and Ratings.csv from it.', chooseFiles: 'Choose files', profile: 'Profile',
  stremioHow: 'Your Stremio email and password are used once to read your library, and are not saved.', importBtn: 'Import', importing: 'Importing…',
  importWatches: 'views', importTitles: 'titles', importLikes: 'ratings', importMissing: 'names not recognised',
  importNoRatings: 'This file has no likes: Netflix leaves them out of the viewing history. To get them: Account → "Download your personal information". A ZIP arrives after a few days; drop it (or the Ratings.csv inside) here.', importZipHint: 'You can also drop the full Netflix ZIP', importStremioHistory: 'Stremio watch history',
  importFailed: 'Import failed. Try again', importUnknownFile: 'Unknown file', stremioLoginFailed: 'Wrong Stremio email or password', foundTorrents1: 'Found', foundTorrents2: 'sources, all of them torrent links', torrentsHint: 'The app plays direct video links only, so there is nothing here it can play.', builtIn: 'Built in · Hebrew subtitles',
  discoverType: 'Type', discoverCatalog: 'Catalog', discoverGenre: 'Genre', discoverCollections: 'Collections',
  discoverForYou: 'Top Picks for You', discoverPopular: 'Popular', discoverNew: 'New', discoverTopRated: 'Top Rated of All Time',
  discoverFreeClassics: 'Free Classics', discoverAllGenres: 'All genres', discoverFilters: 'Catalog filters',
  discoverYear: 'Year', discoverAllYears: 'All years', discoverClearFilters: 'Clear filters',
  discoverEmpty: 'No titles match these filters', discoverAddonCatalogs: 'From your addons', discoverBuiltIn: 'Built-in',
  subPosition: 'Position', subLower: 'Lower', subHigher: 'Higher', subLoadFailed: "Couldn't load subtitles — tap again to retry",
  noAudioInBrowser: 'No audio in browser', audioRemuxing: 'Converting audio for browser playback…', audioSwitchFailed: "Couldn't switch audio track", switchingSource: 'Switching to another source…',
  secHome: 'Home', spotlightShow: 'Show Spotlight', spotlightShowHint: 'Rotating banner at the top of Home from your chosen catalogs',
  spotlightCatalogs: 'Spotlight catalogs', spotlightCatalogsHint: 'Up to 3 catalogs taking turns in the main banner (2 titles each)',
  spotlightRows: 'Show their rows on Home', spotlightRowsHint: 'Adds a row on Home for each catalog picked for Spotlight',
  spotlightPreview: 'Preview', spotlightSearch: 'Search catalog or addon…', spotlightDefault: 'Default',
  spotlightSelected: 'Selected', spotlightRemoveToAdd: 'Remove one to add', spotlightTitlesCount: 'titles',
  spotlightCatalogsCount: 'catalogs', spotlightPickHint: 'Pick up to 3 catalogs from the list below',
  spotlightEmptySearch: 'No matching catalogs', spotlightOff: 'Off', spotlightNoPreview: 'No titles with artwork available in the chosen catalogs',
  secStremio: 'Stremio Account', stremioAccountHint: 'Sync addons, My List, watch progress and likes across all your devices',
  stremioEmail: 'Email', stremioPassword: 'Password', stremioSignIn: 'Sign in', stremioSigningIn: 'Signing in…',
  stremioPasswordNote: 'Your password is used once to sign in and is never saved',
  stremioSyncedPrefix: 'Synced', stremioSyncing: 'Syncing…', stremioSyncNow: 'Sync now', stremioSignOut: 'Sign out',
  stremioSignedIn: 'Signed in to Stremio', stremioSignedOut: 'Signed out of Stremio',
  stremioSyncDone: 'Sync complete', stremioSyncFailed: 'Sync failed. Try again',
  stremioSessionExpired: 'Stremio session expired — please sign in again',
  stremioAddonsCount: 'addons', stremioLibraryCount: 'in library',
  stremioWelcomeTitle: 'Connect your Stremio account',
  stremioWelcomeDesc: 'Your addons, list, watch progress and likes will sync automatically across PC, phone and TV.',
  stremioWelcomeDismiss: 'Not now',
};

const dicts: Record<Lang, Dict> = { he, en };

export type TKey = keyof Dict;

export function useT() {
  const lang = useStore((s) => s.settings.lang);
  const d = dicts[lang];
  return (k: TKey) => d[k];
}

export function useLang() {
  return useStore((s) => s.settings.lang);
}

export function tFor(lang: Lang, k: TKey) { return dicts[lang][k]; }

const GENRES_HE: Record<string, string> = {
  Action: 'אקשן', Adventure: 'הרפתקאות', Animation: 'אנימציה', Biography: 'ביוגרפיה', Comedy: 'קומדיה', Crime: 'פשע',
  Documentary: 'דוקומנטרי', Drama: 'דרמה', Family: 'משפחה', Fantasy: 'פנטזיה', History: 'היסטוריה', Horror: 'אימה',
  Mystery: 'מסתורין', Romance: 'רומנטיקה', 'Sci-Fi': 'מדע בדיוני', Sport: 'ספורט', Thriller: 'מותחן', War: 'מלחמה',
  Western: 'מערבון', Music: 'מוזיקה', Musical: 'מחזמר', 'Reality-TV': 'ריאליטי', 'Talk-Show': 'אירוח', 'Game-Show': 'שעשועון',
  Kids: 'ילדים', News: 'חדשות', Soap: 'אופרת סבון', Politics: 'פוליטיקה', 'TV Movie': 'סרט טלוויזיה', Anime: 'אנימה',
  'Science Fiction': 'מדע בדיוני', 'Action & Adventure': 'אקשן והרפתקאות', 'Sci-Fi & Fantasy': 'מדע בדיוני ופנטזיה',
  'War & Politics': 'מלחמה ופוליטיקה', Reality: 'ריאליטי', Short: 'קצר', 'Film-Noir': 'פילם נואר', Talk: 'אירוח',
  Sports: 'ספורט', Supernatural: 'על-טבעי', Psychological: 'פסיכולוגי', 'Slice of Life': 'חיי יומיום', Mecha: 'מכה',
};

export function genreLabel(g: string, lang: Lang) {
  return lang === 'he' ? GENRES_HE[g] || g : g;
}

export function formatRuntime(rt: string | undefined, lang: Lang) {
  if (!rt) return '';
  const m = /(\d+)/.exec(rt);
  if (!m) return rt;
  const mins = Number(m[1]);
  const h = Math.floor(mins / 60);
  const mm = mins % 60;
  if (lang === 'he') return h ? `${h} שע׳ ${mm ? mm + ' דק׳' : ''}`.trim() : `${mm} דק׳`;
  return h ? `${h}h ${mm ? mm + 'm' : ''}`.trim() : `${mm}m`;
}
