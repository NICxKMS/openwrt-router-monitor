# First input: du -ak, actual KiB allocated per path and total at root.
# Second input: existing queue filenames in eviction priority order.
FILENAME!="-" {
    if(!match($0,/^[0-9]+[ \t]+/)){bad=1;next}
    size=substr($0,1,RLENGTH)+0
    path=substr($0,RLENGTH+1)
    if(path==root){total=size*1024;have_total=1}
    else if(index(path,root "/")==1)blocks[path]=size*1024
    next
}
{
    if(bad||!have_total){bad=1;next}
    if(!($0 in blocks)){bad=1;next}
    if(total>limit){print $0;total-=blocks[$0]}
}
END{if(bad||!have_total)exit 1}
