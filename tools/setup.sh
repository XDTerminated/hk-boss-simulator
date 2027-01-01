#!/usr/bin/env bash
# One-command setup for macOS / Linux: toolchain -> decompiled reference -> extracted assets.
#
#   npm run setup
#
# Everything it downloads (Python, .NET, decompiler, caches, libvorbis) goes into .tools/ and .venv/ in this folder,
# both git-ignored; nothing is installed system-wide. Needs: Hollow Knight (Steam), node, uv, a C compiler and make.
# Set HK_DIR if the game is not in the default Steam library. Safe to re-run: finished parts are skipped.
set -euo pipefail
cd "$(dirname "$0")/.."
T="$PWD/.tools"; PY="$PWD/.venv/bin/python"
mkdir -p "$T/src" reference/decompiled
for c in uv curl make cc; do command -v "$c" >/dev/null || { echo "setup: '$c' is required" >&2; exit 1; }; done

export UV_PYTHON_INSTALL_DIR="$T/python" UV_CACHE_DIR="$T/cache/uv" UV_PYTHON_PREFERENCE=only-managed UV_PYTHON_INSTALL_BIN=0
export UV_PYTHON_DOWNLOADS=automatic  # into UV_PYTHON_INSTALL_DIR above, even if the user config turns downloads off
export DOTNET_ROOT="$T/dotnet" DOTNET_CLI_HOME="$T/dotnet" NUGET_PACKAGES="$T/cache/nuget"
export XDG_DATA_HOME="$T/share"  # NuGet's migration marker
export DOTNET_CLI_TELEMETRY_OPTOUT=1 DOTNET_GENERATE_ASPNET_CERTIFICATE=false DOTNET_NOLOGO=1

echo "== Python"
if [ ! -x "$PY" ]; then
  uv venv -q .venv --python 3.12
  uv pip install -q -p .venv UnityPy TypeTreeGeneratorAPI fsb5 soundfile fonttools pycryptodome pillow numpy
fi

echo "== libogg / libvorbis (lossless audio rebuild)"
fetch() { # url sha256 dir
  curl -fsSL "$1" -o "$T/src/$3.tgz"
  echo "$2  $T/src/$3.tgz" | { command -v sha256sum >/dev/null && sha256sum -c - || shasum -a 256 -c -; } >/dev/null
  mkdir -p "$T/src/$3" && tar xzf "$T/src/$3.tgz" -C "$T/src/$3" --strip-components 1
}
if ! ls "$T"/libbuild/lib/libvorbisenc.* >/dev/null 2>&1; then
  fetch https://downloads.xiph.org/releases/ogg/libogg-1.3.5.tar.gz 0eb4b4b9420a0f51db142ba3f9c64b333f826532dc0f48c6410ae51f4799b664 ogg
  fetch https://downloads.xiph.org/releases/vorbis/libvorbis-1.3.7.tar.gz 0e982409a9c3fc82ee06e08205b1355e5c6aa4c36bca58146ef399621b0ce5ab vorbis
  (cd "$T/src/ogg" && ./configure --prefix="$T/libbuild" --disable-static && make -j4 install) >"$T/src/ogg.log" 2>&1
  # current Apple linkers reject this obsolete flag
  sed -i.bak 's/-force_cpusubtype_ALL//g' "$T/src/vorbis/configure"
  (cd "$T/src/vorbis" && ./configure --prefix="$T/libbuild" --with-ogg="$T/libbuild" --disable-static && make -j4 -C lib install) >"$T/src/vorbis.log" 2>&1
fi

echo "== .NET and ILSpy (decompiled game code: enum labels, charm costs, porting reference)"
if [ ! -x "$T/ilspy/ilspycmd" ]; then
  curl -fsSL https://dot.net/v1/dotnet-install.sh -o "$T/src/dotnet-install.sh"
  bash "$T/src/dotnet-install.sh" --channel 10.0 --install-dir "$T/dotnet" --no-path >/dev/null
  "$T/dotnet/dotnet" tool install ilspycmd --version 11.3.0.10298 --tool-path "$T/ilspy" >/dev/null
fi
MANAGED="$(cd tools && "$PY" -c 'import hkassets; print(hkassets.HK_MANAGED)')"
for d in Assembly-CSharp PlayMaker TeamCherry.TK2D TeamCherry.SharedUtils; do
  if [ ! -d "$T/dec/$d" ]; then
    mkdir -p "$T/dec"
    "$T/ilspy/ilspycmd" -p -o "$T/dec/$d.part" "$MANAGED/$d.dll" && mv "$T/dec/$d.part" "$T/dec/$d" &
  fi
done
wait
cp "$T"/dec/Assembly-CSharp/*.cs reference/decompiled/
ln -sfn ../../.tools/dec/PlayMaker reference/decompiled/playmaker
ln -sfn ../../.tools/dec/TeamCherry.TK2D reference/decompiled/tk2d
(cd tools && "$PY" build_action_index.py ../.tools/dec/Assembly-CSharp ../.tools/dec/PlayMaker && "$PY" dump_reference_fsms.py | tail -1)

echo "== Game assets"
"$PY" tools/setup_assets.py "$@"
echo "Done. Start with: npm run dev"
