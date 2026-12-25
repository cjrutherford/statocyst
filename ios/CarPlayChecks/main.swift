import Foundation

let first = CarPlayTrack(id: "local", title: "Local", artist: "One", album: "A",
                         albumArtist: nil, durationMs: 30000, isDownloaded: true)
let second = CarPlayTrack(id: "remote", title: "Remote", artist: "One", album: "A",
                          albumArtist: nil, durationMs: 30000, isDownloaded: false)
let tracks = [first, second]
let library = CarPlayBrowse.library(tracks: tracks, isOffline: false)
precondition(library[0].rows.map { $0.destination } == [.track("local"), .track("remote")])
let recovery = CarPlayBrowse.library(tracks: tracks, isOffline: false, needsSignIn: true)
precondition(recovery[0].rows[0].destination == .empty)
precondition(recovery[0].rows[0].subtitle?.contains("iPhone") == true)
precondition(recovery[0].rows[1].destination == .track("local"))
precondition(CarPlayBrowse.downloaded(tracks: tracks)[0].rows.count == 1)
precondition(CarPlayBrowse.library(tracks: [], isOffline: true)[0].rows[0].title == "You're offline")
