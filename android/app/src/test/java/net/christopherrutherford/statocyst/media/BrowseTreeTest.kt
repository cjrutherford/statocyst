package net.christopherrutherford.statocyst.media

import net.christopherrutherford.statocyst.db.MediaItemEntity
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class BrowseTreeTest {

    private fun entity(
        id: String,
        title: String,
        artist: String,
        album: String,
        albumArtist: String? = artist,
        trackNo: Int? = null,
        discNo: Int? = null,
    ): MediaItemEntity = MediaItemEntity(
        id = id,
        sourceId = "jellyfin",
        path = id,
        pathKey = "jellyfin:$id",
        fileName = title,
        ext = "flac",
        sizeBytes = 0,
        mtimeMs = 0,
        title = title,
        artist = artist,
        album = album,
        albumArtist = albumArtist,
        trackNo = trackNo,
        discNo = discNo,
        year = null,
        genre = null,
        durationMs = 200_000,
        bitrate = null,
        sampleRate = null,
        channels = null,
        codec = null,
        format = "flac",
        artworkPath = null,
        jellyfinImageTag = null,
        sourceKind = "jellyfin",
        sourceLabel = "Jellyfin",
        addedAt = "",
        updatedAt = "",
        missing = false,
        albumId = null,
    )

    private val catalog = listOf(
        entity("t1", "Eat The Elephant", "A Perfect Circle", "Eat The Elephant", trackNo = 1),
        entity("t2", "Disillusioned", "A Perfect Circle", "Eat The Elephant", trackNo = 2),
        entity("t3", "The Hollow", "A Perfect Circle", "Mer de Noms", trackNo = 3),
        entity("t4", "Cochise", "Audioslave", "Audioslave", trackNo = 1),
    )

    private val data = BrowseData(catalog)

    @Test
    fun rootHasStableId() {
        assertEquals(BrowseIds.ROOT, BrowseTree.root().id)
        assertEquals("Statocyst", BrowseTree.root().title)
    }

    @Test
    fun rootShowsOnlyFoldersThatHaveContent() {
        val bare = BrowseTree.children(BrowseIds.ROOT, data)
        assertEquals(listOf(BrowseIds.ALBUMS, BrowseIds.ARTISTS, BrowseIds.TRACKS), bare.map { it.id })

        val full = BrowseTree.children(
            BrowseIds.ROOT,
            data.copy(
                recents = listOf("t1"),
                favorites = listOf("t2"),
                playlists = listOf(PlaylistInfo("p1", "Mix", listOf("t1"))),
                queue = listOf(QueueEntry("q_1", "t1")),
                podcastFeeds = listOf(
                    PodcastFeedInfo("pod1", "Deep Water", "Studio", null, listOf("p1")),
                ),
                carMixes = listOf(
                    CarMix(
                        "daily-drift",
                        "Daily drift",
                        "Favorites + today's plays",
                        listOf("t1"),
                        mapOf("t1" to "More from your top artists"),
                    ),
                ),
            ),
        )
        assertEquals(BrowseIds.ROOT_FOLDERS, full.map { it.id })
    }

    @Test
    fun forYouFolderListsMixesAndCarriesReasonsIntoTheTrackList() {
        val withMixes = data.copy(
            carMixes = listOf(
                CarMix(
                    "daily-drift",
                    "Daily drift",
                    "Favorites + today's plays",
                    listOf("t1", "t4"),
                    mapOf("t1" to "More from your top artists"),
                ),
                CarMix("favorites-radio", "Favorites radio", "One tap", listOf("t2"), emptyMap()),
            ),
        )

        val root = BrowseTree.children(BrowseIds.ROOT, withMixes)
        assertEquals(BrowseIds.FOR_YOU, root.first().id)
        assertEquals("For you", root.first().title)

        val mixes = BrowseTree.children(BrowseIds.FOR_YOU, withMixes)
        assertEquals(
            listOf("car-mix::daily-drift", "car-mix::favorites-radio"),
            mixes.map { it.id },
        )
        assertEquals(ChildStyle.LIST, mixes.first().childStyle)

        val tracks = BrowseTree.children("car-mix::daily-drift", withMixes)
        assertEquals(listOf("t1", "t4"), tracks.map { it.trackId })
        assertEquals("A Perfect Circle · More from your top artists", tracks.first().subtitle)
        assertEquals("Audioslave", tracks.last().subtitle)
        assertEquals(listOf("t1", "t4"), BrowseTree.contextTrackIds("car-mix::daily-drift", withMixes))
        assertEquals("car-mix::daily-drift", BrowseTree.node("car-mix::daily-drift", withMixes)?.id)
    }

    @Test
    fun staleForYouFolderAsksThePhoneToRefresh() {
        val withMixes = data.copy(
            carMixes = listOf(
                CarMix("daily-drift", "Daily drift", "Picks", listOf("t1"), emptyMap()),
            ),
            carMixesStale = true,
        )
        val forYou = BrowseTree.children(BrowseIds.ROOT, withMixes)
            .first { it.id == BrowseIds.FOR_YOU }
        assertEquals("Open Statocyst on your phone to refresh", forYou.subtitle)
    }

    @Test
    fun podcastFolderGroupsShowsAndEpisodes() {
        val episode = entity("p1", "Episode One", "Deep Water", "Deep Water").copy(
            path = "https://example.com/one.mp3",
            pathKey = "podcast:pod1:one",
            sourceId = "podcast",
            sourceKind = "podcast",
            sourceLabel = "Podcasts",
            format = "audio/mpeg",
            artworkPath = "/tmp/podcast-art.png",
            mediaKind = "podcast",
        )
        val withPodcasts = data.copy(
            podcastFeeds = listOf(
                PodcastFeedInfo("pod1", "Deep Water", "Studio", "/tmp/feed-art.png", listOf("p1")),
            ),
            podcastMedia = mapOf("p1" to episode),
        )

        assertTrue(BrowseIds.PODCASTS in BrowseTree.children(BrowseIds.ROOT, withPodcasts).map { it.id })
        val shows = BrowseTree.children(BrowseIds.PODCASTS, withPodcasts)
        assertEquals(listOf("podcast-feed::pod1"), shows.map { it.id })
        assertEquals("/tmp/feed-art.png", shows.single().podcastArtworkPath)

        val episodes = BrowseTree.children("podcast-feed::pod1", withPodcasts)
        assertEquals(listOf("track::p1@@podcast-feed::pod1"), episodes.map { it.id })
        assertEquals("/tmp/podcast-art.png", episodes.single().podcastArtworkPath)
        assertEquals(listOf("p1"), BrowseTree.contextTrackIds("podcast-feed::pod1", withPodcasts))
        assertNotNull(BrowseTree.node("track::p1@@podcast-feed::pod1", withPodcasts))
    }

    @Test
    fun albumsAreDistinctSortedAndStable() {
        val albums = BrowseTree.children(BrowseIds.ALBUMS, data)
        assertEquals(
            listOf(
                "album::Audioslave::Audioslave",
                "album::A Perfect Circle::Eat The Elephant",
                "album::A Perfect Circle::Mer de Noms",
            ),
            albums.map { it.id },
        )
    }

    @Test
    fun albumChildrenReturnThatAlbumsTracksOrderedByTrackNumber() {
        val id = BrowseIds.album("A Perfect Circle", "Eat The Elephant")
        val tracks = BrowseTree.children(id, data)
        assertEquals(listOf("track::t1@@$id", "track::t2@@$id"), tracks.map { it.id })
        assertEquals(listOf("t1", "t2"), tracks.map { it.trackId })
        assertEquals(listOf("Eat The Elephant", "Disillusioned"), tracks.map { it.title })
        assertTrue(tracks.all { it.playable })
    }

    @Test
    fun artistsAreDistinctSortedAndStable() {
        val artists = BrowseTree.children(BrowseIds.ARTISTS, data)
        assertEquals(
            listOf("artist::A Perfect Circle", "artist::Audioslave"),
            artists.map { it.id },
        )
    }

    @Test
    fun artistChildrenReturnThatArtistsTracks() {
        val tracks = BrowseTree.children(BrowseIds.artist("Audioslave"), data)
        assertEquals(listOf("t4"), tracks.map { it.trackId })
        assertEquals("Cochise", tracks.first().title)
    }

    @Test
    fun tracksFolderReturnsAllTracks() {
        val tracks = BrowseTree.children(BrowseIds.TRACKS, data)
        assertEquals(4, tracks.size)
        assertEquals(catalog.map { it.id }.toSet(), tracks.map { it.trackId }.toSet())
        assertEquals(tracks.map { it.title.lowercase() }.sorted(), tracks.map { it.title.lowercase() })
    }

    @Test
    fun queueFolderMirrorsLiveQueueIncludingDuplicates() {
        val withQueue = data.copy(queue = listOf(QueueEntry("q_a", "t3"), QueueEntry("q_b", "t3"), QueueEntry("q_c", "gone")))
        val nodes = BrowseTree.children(BrowseIds.QUEUE, withQueue)
        assertEquals(listOf("queue::q_a", "queue::q_b"), nodes.map { it.id })
        assertTrue(nodes.all { it.playable && it.trackId == "t3" })
        assertEquals("The Hollow", BrowseTree.node("queue::q_b", withQueue)?.title)
        assertEquals("q_b", BrowseIds.queueEntryId("queue::q_b"))
    }

    @Test
    fun favoritesAndRecentsKeepGivenOrderAndSkipUnknownTracks() {
        val d = data.copy(favorites = listOf("t4", "missing", "t1"), recents = listOf("t2", "t3"))
        assertEquals(listOf("t4", "t1"), BrowseTree.children(BrowseIds.FAVORITES, d).map { it.trackId })
        assertEquals(listOf("t2", "t3"), BrowseTree.children(BrowseIds.RECENTS, d).map { it.trackId })
    }

    @Test
    fun playlistsListAndExpand() {
        val d = data.copy(playlists = listOf(PlaylistInfo("p1", "Road trip", listOf("t4", "t1")), PlaylistInfo("p2", "Empty", emptyList())))
        val lists = BrowseTree.children(BrowseIds.PLAYLISTS, d)
        assertEquals(listOf("playlist::p1", "playlist::p2"), lists.map { it.id })
        assertEquals("2 tracks", lists.first().subtitle)
        assertEquals(listOf("t4", "t1"), BrowseTree.children("playlist::p1", d).map { it.trackId })
        assertEquals("Road trip", BrowseTree.node("playlist::p1", d)?.title)
    }

    @Test
    fun trackIdsCarryTheirFolderSoPlayQueuesTheWholeList() {
        val albumId = BrowseIds.album("A Perfect Circle", "Eat The Elephant")
        val mediaId = BrowseTree.children(albumId, data).first().id
        assertEquals("t1", BrowseIds.trackEntityId(mediaId))
        assertEquals(albumId, BrowseIds.contextOf(mediaId))
        assertEquals(listOf("t1", "t2"), BrowseTree.contextTrackIds(albumId, data))
        assertEquals("Eat The Elephant", BrowseTree.node(mediaId, data)?.title)
        assertNull(BrowseIds.contextOf("track::t1"))
        assertNull(BrowseTree.contextTrackIds("nonsense", data))
    }

    @Test
    fun pagingSlicesWithoutOverlapAndHandlesEdges() {
        val many = BrowseData((1..25).map { entity("t$it", "Song %02d".format(it), "A", "B") })
        fun page(n: Int) = BrowseTree.children(BrowseIds.TRACKS, many, n, 10).map { it.trackId }
        assertEquals(10, page(0).size)
        assertEquals(10, page(1).size)
        assertEquals(5, page(2).size)
        assertEquals(emptyList<String>(), page(3))
        assertEquals(25, (page(0) + page(1) + page(2)).toSet().size)
        assertEquals(25, BrowseTree.children(BrowseIds.TRACKS, many).size)
        assertEquals(emptyList<String>(), BrowseTree.children(BrowseIds.TRACKS, many, 0, 0).map { it.id })
        assertEquals(10, BrowseTree.children(BrowseIds.TRACKS, many, 1, 10).size)
        assertEquals(25, BrowseTree.children(BrowseIds.TRACKS, many, 0, Int.MAX_VALUE).size)
    }

    @Test
    fun contextWindowIsBoundedAndKeepsTheTarget() {
        val ids = (0 until 1000).map { "t$it" }
        val (slice, at) = BrowseTree.window(ids, 500)
        assertEquals(BrowseTree.CONTEXT_BEFORE + BrowseTree.CONTEXT_AFTER + 1, slice.size)
        assertEquals("t500", slice[at])
        val (head, headAt) = BrowseTree.window(ids, 0)
        assertEquals(0, headAt)
        assertEquals(BrowseTree.CONTEXT_AFTER + 1, head.size)
        val (tail, tailAt) = BrowseTree.window(ids, 999)
        assertEquals("t999", tail[tailAt])
    }

    @Test
    fun foldersCarryGridOrListHints() {
        assertEquals(ChildStyle.GRID, BrowseTree.node(BrowseIds.ALBUMS, data)?.childStyle)
        assertEquals(ChildStyle.LIST, BrowseTree.node(BrowseIds.TRACKS, data)?.childStyle)
    }

    @Test
    fun nodeResolvesTrackId() {
        val node = BrowseTree.node("track::t3", data)
        assertEquals("The Hollow", node?.title)
        assertEquals("track::t3", node?.id)
        assertEquals("t3", node?.trackId)
    }

    @Test
    fun nodeResolvesFolderId() {
        assertEquals("Albums", BrowseTree.node(BrowseIds.ALBUMS, data)?.title)
    }

    @Test
    fun nodeReturnsNullForUnknownId() {
        assertNull(BrowseTree.node("track::does-not-exist", data))
    }

    @Test
    fun treeIsDeterministicAcrossRepeatedCalls() {
        val first = BrowseTree.children(BrowseIds.ALBUMS, data).map { it.id }
        val second = BrowseTree.children(BrowseIds.ALBUMS, data).map { it.id }
        assertEquals(first, second)
    }

    @Test
    fun voiceMatchesSongSeparatelyFromArtistAndAlbum() {
        val library = BrowseData(catalog + entity("cover", "Cochise", "Another Artist", "Covers"))
        assertEquals(listOf("t4"), BrowseTree.voiceTracks("Play Cochise by Audioslave on Statocyst", library))
        assertEquals(listOf("cover"), BrowseTree.voiceTracks("Cochise by Another Artist", library,
            title = "Cochise", artist = "Another Artist", album = "Covers"))
        assertEquals(listOf("t1"), BrowseTree.voiceTracks("", data, title = "Eat The Elephant"))
        assertEquals(listOf("t1"), BrowseTree.voiceTracks("Eat The Elephant", data))
        assertEquals(emptyList<String>(), BrowseTree.voiceTracks("Cochise by Nobody", library))
        assertEquals(setOf("t1", "t2", "t3"), BrowseTree.voiceTracks("", data, artist = "A Perfect Circle").toSet())
    }

    @Test
    fun voiceMatchFlagsSongRequestsForRadio() {
        val library = BrowseData(catalog + entity("song", "Stand By Me", "Ben E. King", "Singles"))
        assertEquals(BrowseTree.VoiceMatch(listOf("song"), song = true), BrowseTree.voiceMatch("Play Stand By Me", library))
        assertEquals(BrowseTree.VoiceMatch(listOf("t1"), song = true), BrowseTree.voiceMatch("", data, title = "Eat The Elephant"))
        // A partial title is still a song request; its best match seeds the radio.
        val partial = BrowseTree.voiceMatch("stand by", library)
        assertTrue(partial.song)
        assertEquals("song", partial.ids.first())
        // A whole artist or album is played as is, not as a radio.
        assertFalse(BrowseTree.voiceMatch("Audioslave", data).song)
        assertFalse(BrowseTree.voiceMatch("", data, artist = "A Perfect Circle").song)
    }

    @Test
    fun voicePreservesLiteralSongNames() {
        val library = BrowseData(catalog + entity("song", "Stand By Me", "Ben E. King", "Singles"))
        assertEquals(listOf("song"), BrowseTree.voiceTracks("Stand By Me", library))
        assertEquals(listOf("song"), BrowseTree.voiceTracks("Play Stand By Me", library))
        assertEquals(listOf("song"), BrowseTree.voiceTracks("Stand By Me by Ben E King", library))
    }

    @Test
    fun searchByExactArtistReturnsThatArtistsTracks() {
        assertEquals(listOf("t4"), BrowseTree.search("audioslave", data))
        assertEquals(setOf("t1", "t2", "t3"), BrowseTree.search("A Perfect Circle", data).toSet())
    }

    @Test
    fun searchByExactAlbumKeepsAlbumOrder() {
        assertEquals(listOf("t1", "t2"), BrowseTree.search("eat the elephant", data))
    }

    @Test
    fun searchRanksTitleMatchesAndIgnoresPunctuationAndCase() {
        assertEquals("t3", BrowseTree.search("THE hollow!", data).first())
        assertEquals(listOf("t4"), BrowseTree.search("cochise", data))
        // Words may come from title + artist ("song by artist").
        assertEquals(listOf("t4"), BrowseTree.search("cochise audioslave", data))
        assertEquals(emptyList<String>(), BrowseTree.search("nothing like this", data))
        assertEquals(emptyList<String>(), BrowseTree.search("   ", data))
    }

    @Test
    fun searchResultsCarrySearchContextAndPage() {
        val nodes = BrowseTree.searchResult("perfect circle", data)
        assertEquals(3, nodes.size)
        assertEquals(BrowseIds.search("perfect circle"), BrowseIds.contextOf(nodes.first().id))
        assertEquals(BrowseTree.search("perfect circle", data), BrowseTree.contextTrackIds(BrowseIds.search("perfect circle"), data))
        assertEquals(1, BrowseTree.searchResult("perfect circle", data, 1, 2).size)
    }

    @Test
    fun noticeLeadsTheRootAndOpensEmpty() {
        val empty = BrowseData(tracks = emptyList(), notice = BrowseNotice.EMPTY_LIBRARY)
        val root = BrowseTree.children(BrowseIds.ROOT, empty)
        assertEquals(BrowseIds.NOTICE, root.first().id)
        assertTrue(!root.first().playable)
        assertEquals(emptyList<String>(), BrowseTree.children(BrowseIds.NOTICE, empty).map { it.id })
        assertNull(BrowseTree.node(BrowseIds.NOTICE, BrowseData(tracks = emptyList())))
    }

    @Test
    fun radioFolderOffersCurrentThenFavoritesAndRecentsAsPlayableSeeds() {
        val d = data.copy(currentTrackId = "t3", favorites = listOf("t4", "t3"), recents = listOf("t1"))
        val root = BrowseTree.children(BrowseIds.ROOT, d).map { it.id }
        assertTrue(BrowseIds.RADIO in root)
        val seeds = BrowseTree.children(BrowseIds.RADIO, d)
        assertEquals(listOf("radio::t3", "radio::t4", "radio::t1"), seeds.map { it.id })
        assertTrue(seeds.all { it.playable })
        assertEquals("The Hollow Radio", seeds.first().title)
        assertEquals("t3", BrowseIds.radioSeed(seeds.first().id))
        assertNull(BrowseIds.radioSeed("track::t3"))
    }

    @Test
    fun radioFolderIsHiddenWithoutSeeds() {
        assertTrue(BrowseIds.RADIO !in BrowseTree.children(BrowseIds.ROOT, data).map { it.id })
    }
}
