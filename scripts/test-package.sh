#!/bin/sh
# Exercise only the files a user gets, outside the source checkout.
set -eu
root=$(pwd -P)
version=$(sed -n 's/^ *version: "\(.*\)"$/\1/p' package.blood)
name="git-sap-$version-macos-arm64"
(
    cd dist
    shasum -a 256 -c SHA256SUMS
    grep -Fqx "$(shasum -a 256 "$name.tar.gz")" SHA256SUMS
)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
cd "$tmp"
tar -xzf "$root/dist/$name.tar.gz"
prefix="$(pwd -P)/$name"
cmp "$root/git-sap" "$prefix/bin/git-sap"
for notice in LICENSE THIRD_PARTY_NOTICES.txt THIRD-PARTY-NOTICES.md UNICODE-LICENSE.txt; do
    test -s "$prefix/$notice"
done
export PATH="$prefix/bin:$PATH" HOME="$prefix" LC_ALL=C
export GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null GIT_TERMINAL_PROMPT=0
export MANPATH="$prefix/share/man:" PAGER=cat GIT_PAGER=cat MANPAGER=cat
test "$(command -v git-sap)" = "$prefix/bin/git-sap"
test "$(git sap --version)" = "git-sap $version"
git sap -h >short
grep -q -- '--print-path' short
mandoc -T lint -W warning "$prefix/share/man/man1/git-sap.1"
git sap --help >long
git help sap >manual
grep -q 'GIT-SAP(1)' long
cmp long manual
git init -q --template= -b main orchard
cd orchard
printf 'target/\n' >.gitignore
git add .gitignore
git -c user.name=Sap -c user.email=sap@example.org commit -qm seed
export SAP_SHARE="$prefix/share"
/bin/bash --noprofile --norc -ec '
    source "$SAP_SHARE/bash-completion/completions/git-sap"
    COMP_WORDS=(git-sap st)
    COMP_CWORD=1
    _sap_direct
    test "${COMPREPLY[*]}" = stats
    COMP_WORDS=(git-sap new --pri)
    COMP_CWORD=2
    _sap_direct
    test "${COMPREPLY[*]}" = "--print-path"
    COMP_WORDS=(git-sap fork --un)
    _sap_direct
    test "${COMPREPLY[*]}" = "--untracked"
    COMP_WORDS=(git-sap fork --no)
    _sap_direct
    test "${COMPREPLY[*]}" = "--no-include"
    warm() {
        COMP_WORDS=(git-sap warm "$@")
        COMP_CWORD=$((${#COMP_WORDS[@]} - 1))
        _sap_direct
        echo "${COMPREPLY[*]}"
    }
    test "$(warm --sl)" = "--slots"
    test "$(warm main --sl)" = "--slots"
    test "$(warm --slots "")" = ""
    test "$(warm --slots 2 ma)" = main
    test "$(warm --slots=2 ma)" = main
    test "$(warm --slots = 2 ma)" = main
    test "$(warm main --slots=2 "")" = ""
'
/bin/zsh -fe -c '
    fpath=("$SAP_SHARE/zsh/site-functions" $fpath)
    autoload -Uz compinit
    compinit -D -u
    [[ $_comps[git-sap] == _git-sap ]]
    compadd() { [[ " $* " == *" doctor "* && " $* " == *" fork "* && " $* " == *" stats "* ]] }
    words=(git sap doc)
    CURRENT=2
    emulate ksh -c _git_sap
    [[ $_ret == 0 ]]
    compadd() { shift; echo "$*" }
    warm() {
        words=(git sap warm "$@")
        CURRENT=$(($#words - 1))
        emulate ksh -c _git_sap
    }
    [[ $(warm --sl) == --slots ]]
    [[ $(warm main --sl) == --slots ]]
    [[ $(warm --slots 2 ma) == main ]]
    [[ $(warm --slots=2 ma) == main ]]
    [[ -z $(warm main --slots=2 "") ]]
'
mkdir target
printf 'original\n' >target/data
git sap doctor >../doctor
grep -q 'Filesystem: apfs' ../doctor
path=$(git sap new -b fix --print-path --include target)
test "$path" = "$(pwd -P)-fix"
test "$(cat "$path/target/data")" = original
printf 'copy\n' >"$path/target/data"
test "$(cat target/data)" = original
git sap list --porcelain >../list
grep -Fqx "worktree $path" ../list
git sap remove "$path"
test ! -e "$path"
printf 'staged\n' >note
git add note
printf 'working\n' >note
printf 'local\n' >extra
cp .git/index ../original-index
fork=$(git sap fork -b trial --print-path --include target)
test "$fork" = "$(pwd -P)-trial"
test "$(git -C "$fork" show :note)" = staged
test "$(cat "$fork/note")" = working
test ! -e "$fork/extra"
test "$(cat "$fork/target/data")" = original
git config --local --add sap.include target
git sap fork -b try/one -b try/two --print-path >../paths
printf '%s\n' "$(pwd -P)-try-one" "$(pwd -P)-try-two" | cmp - ../paths
while IFS= read -r path; do
    test "$(git -C "$path" show :note)" = staged
    test "$(cat "$path/note")" = working
    test "$(cat "$path/target/data")" = original
    test ! -e "$path/extra"
done <../paths
printf 'changed\n' >../orchard-try-one/target/data
test "$(cat ../orchard-try-two/target/data)" = original
test "$(cat target/data)" = original
git sap new -b clean --no-include
test ! -e ../orchard-clean/target
git sap stats >../stats
grep -qx 'Worktrees: 5' ../stats
# Four in orchard, three per fork, and only .gitignore in clean.
grep -qx 'Regular files: 14' ../stats
cmp .git/index ../original-index
echo "Verified $name"
