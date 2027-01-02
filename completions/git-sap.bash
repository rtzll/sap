# shellcheck shell=bash
# Git's Bash completion loads _git_sap for the external "git sap" command.
_git_sap() {
    local idx=${__git_cmd_idx:-0} action candidates item
    action=${words[idx+1]}
    COMPREPLY=()
    if (( cword == idx + 1 )); then
        candidates='new add fork list stats remove warm cool doctor help --version -h --help'
    elif [[ $action == warm || $prev == --from ]]; then
        local refs=(refs/heads)
        if [[ $action == warm ]]; then
            local i branch=0 slots=0
            for ((i=idx+2; i<cword; i++)); do
                case ${words[i]} in
                    --slots)
                        slots=1
                        ((++i))
                        # Bash may split --slots=2 into three words.
                        if [[ ${words[i]} == = ]]; then ((++i)); fi
                        (( i < cword )) || return 0 ;;
                    --slots=*) slots=1 ;;
                    *) branch=1 ;;
                esac
            done
            if (( !slots )) && [[ --slots == "$cur"* ]]; then COMPREPLY+=(--slots); fi
            if (( branch )) || [[ $cur == -* ]]; then return 0; fi
        else
            refs+=(refs/remotes refs/tags)
        fi
        while IFS= read -r item; do
            [[ $item == "$cur"* ]] && COMPREPLY+=("$item")
        done < <(git for-each-ref --format='%(refname:short)' "${refs[@]}" 2>/dev/null)
        return 0
    elif [[ $prev == --include ]]; then
        while IFS= read -r item; do COMPREPLY+=("$item"); done < <(compgen -d -- "$cur")
        return 0
    else
        case $action in
            new|add) candidates='-b --detach --from --include --no-include --print-path -h' ;;
            fork) candidates='-b --detach --untracked --include --no-include --print-path -h' ;;
            list) candidates='--porcelain -z --verbose' ;;
            remove) candidates='--force' ;;
            *) return 0 ;;
        esac
    fi
    for item in $candidates; do
        [[ $item == "$cur"* ]] && COMPREPLY+=("$item")
    done
    return 0
}

_sap_direct() {
    local words=("${COMP_WORDS[@]}") cword=$COMP_CWORD __git_cmd_idx=0
    local cur=${COMP_WORDS[COMP_CWORD]} prev=${COMP_WORDS[COMP_CWORD-1]}
    _git_sap
}
complete -o default -o bashdefault -F _sap_direct git-sap
