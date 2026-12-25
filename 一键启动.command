#!/bin/zsh
cd "$(dirname "$0")"
export PATH="/Users/mac/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
node bin/audiolab.mjs ui
