#!/usr/bin/env bash
# Android relay end-to-end in an emulator against the spikes/p1 stack. Usage: scripts/relay-android-e2e.sh <10.10.7|12.4>
# The emulator must already be booted (adb devices). A forwarder container on the stack's edge network (public-looking
# 203.0.113.53, so the plugin accepts it as a client address) publishes the edge's 443 on a host loopback port; the app
# reaches it at 10.0.2.2 through relay-dev.json (debug builds only). TLS passes through untouched, SNI preserved.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
RELAY="${STATOCYST_RELAY_REPO:-$ROOT/../statocyst-relay}"
PLUGIN="${STATOCYST_RELAY_PLUGIN_REPO:-$ROOT/../statocyst-relay-plugin}"
S3="$RELAY/spikes/s3"
TAG="${1:?usage: relay-android-e2e.sh <jellyfin-tag>}"
ADB="${ADB:-$HOME/Android/Sdk/platform-tools/adb}"
HOST=abcde12345.tunnel.localtest
PORT="${RELAY_FWD_PORT:-18443}"
JF=http://127.0.0.1:18097
export UID_GID="$(id -u):$(id -g)" JF_TAG="$TAG"
case "$TAG" in 10.10*) TFM=net8.0;; *) TFM=net10.0;; esac

"$ADB" devices | grep -q "device$" || { echo "no booted emulator/device in 'adb devices'" >&2; exit 2; }
cleanup() {
  docker rm -f relay-android-fwd >/dev/null 2>&1 || true
  (cd "$S3" && docker compose down >/dev/null 2>&1) || true
}
trap cleanup EXIT
cleanup
# The plugin caches its tunnel chain and device CA here; Pebble makes a new root each start, so a stale cache fails trust.
rm -rf "$S3/work-$TAG/jf-config/data/statocyst-relay"
"$S3/run.sh" up
PDIR="$S3/work-$TAG/jf-config/plugins/StatocystRelay_0.0.1.0"
cp "$PLUGIN/src/Jellyfin.Plugin.StatocystRelay/bin/Release/$TFM/BouncyCastle.Cryptography.dll" "$PDIR/"
(cd "$S3" && docker compose restart jellyfin >/dev/null 2>&1)
H() { (cd "$S3" && docker compose exec -T client /bin-s3/harness -direct http://jellyfin:8096 -swag $HOST:443 "$@"); }
H wizard; H library

# TCP forwarder on the edge network: nothing but bytes, so the client address the edge sees is 203.0.113.53.
docker create --name relay-android-fwd --network s3_edge --ip 203.0.113.53 -p "127.0.0.1:$PORT:8443" node:22 node -e '
const net=require("net");net.createServer(c=>{const u=net.connect(443,"203.0.113.10");c.pipe(u).pipe(c);
const d=()=>{c.destroy();u.destroy()};c.on("error",d);u.on("error",d);c.on("close",d);u.on("close",d)}).listen(8443,"0.0.0.0")' >/dev/null
docker start relay-android-fwd >/dev/null

# Jellyfin admin API is published on 127.0.0.1:18097 (direct, not through the relay).
curl_jf() { curl -fsS -H "Authorization: MediaBrowser Client=\"a\", Device=\"a\", DeviceId=\"a\", Version=\"1\"${TOK:+, Token=\"$TOK\"}" -H 'Content-Type: application/json' "$@"; }
auth=$(curl_jf -d '{"Username":"admin","Pw":"s1-test-pass"}' "$JF/Users/AuthenticateByName")
TOK=$(printf '%s' "$auth" | python3 -c 'import sys,json;print(json.load(sys.stdin)["AccessToken"])')
UID_JF=$(printf '%s' "$auth" | python3 -c 'import sys,json;print(json.load(sys.stdin)["User"]["Id"])')
AUDIO=$(curl_jf "$JF/Items?IncludeItemTypes=Audio&Recursive=true&Limit=1" | python3 -c 'import sys,json;print(json.load(sys.stdin)["Items"][0]["Id"])')

# Pebble root (the server trust stand-in) via the stack's inner network.
CA=$(docker run --rm --network s3_inner -v "$S3/pebble/pebble.minica.pem:/ca.pem:ro" node:22 curl -fsS --cacert /ca.pem https://pebble:15000/roots/0)
CAB64=$(printf '%s' "$CA" | base64 -w0)

# Wait for the plugin's tunnel and arm a fresh pairing code (admin API). Pin = SPKI hash of the tunnel leaf.
spki() { echo | openssl s_client -connect 127.0.0.1:$PORT -servername $HOST -tls1_3 2>/dev/null | openssl x509 -pubkey -noout 2>/dev/null \
    | openssl pkey -pubin -outform DER 2>/dev/null | sha256sum | cut -d" " -f1 || true; }
EMPTY=e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855
PIN=""
for i in $(seq 1 60); do # ready = the tunnel leaf is served and has stayed the same across two reads (no cert swap pending)
  A=$(spki); sleep 4; B=$(spki)
  [ "$A" != "$EMPTY" ] && [ "$A" = "$B" ] && { PIN=$B; break; }
done
[ -n "$PIN" ] || { echo "tunnel never became ready" >&2; exit 3; }
CODE=$(curl_jf -X POST "$JF/StatocystRelay/Pairing/Code" | python3 -c 'import sys,json;print(json.load(sys.stdin)["code"])')
echo "== android relay e2e on Jellyfin $TAG: host=$HOST pin=$PIN item=$AUDIO"

cd "$ROOT/android"
JAVA_HOME="${JAVA_HOME:-/home/cjrutherford/.cache/aetheria-jdk21}" ANDROID_HOME="${ANDROID_HOME:-$HOME/Android/Sdk}" \
timeout 900 ./gradlew --console=plain connectedDebugAndroidTest \
  -Pandroid.testInstrumentationRunnerArguments.class=net.christopherrutherford.statocyst.relay.RelayEmulatorE2eTest \
  -Pandroid.testInstrumentationRunnerArguments.relayHost=$HOST \
  -Pandroid.testInstrumentationRunnerArguments.relayResolve=10.0.2.2:$PORT \
  -Pandroid.testInstrumentationRunnerArguments.relayCaPemB64=$CAB64 \
  -Pandroid.testInstrumentationRunnerArguments.relayCode=$CODE \
  -Pandroid.testInstrumentationRunnerArguments.relayPin=$PIN \
  -Pandroid.testInstrumentationRunnerArguments.jfUserId=$UID_JF \
  -Pandroid.testInstrumentationRunnerArguments.jfToken=$TOK \
  -Pandroid.testInstrumentationRunnerArguments.audioItemId=$AUDIO 2>&1 | tail -40
echo "== relay logcat"; "$ADB" logcat -d -s RelayE2e RelayService 2>&1 | tail -15
