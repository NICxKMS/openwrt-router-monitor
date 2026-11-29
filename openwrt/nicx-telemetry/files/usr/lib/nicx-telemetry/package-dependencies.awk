# APK installed database: P/V/D fields only. No file lists, configuration or addresses.
# Resolve only real installed names. Virtual/ambiguous dependencies remain unresolved.
function safe(s){return s~/^[a-zA-Z0-9_.:+@~-]+$/&&length(s)<=80}
function save(){
 if(safe(name)&&safe(version)&&packages<1024){
  packages++;full[name]=name "-" version
  if(length(full[name])<=160)byVersion[full[name]]=name
  deps[name]=dep
 }
 name=version=dep=""
}
function walk(name,depth,   d,a,i,n,k){
 if(depth>=16||visitedCount>=128){limited=1;return}
 n=split(deps[name],a,/[[:space:]]+/)
 for(i=1;i<=n;i++){
  d=a[i];if(d==""||d~/^!/)continue
  sub(/[<>=~].*$/,"",d)
  if(!safe(d)||!(d in full)){unresolved++;continue}
  if(d in visited)continue
  visited[d]=1;visitedCount++
  if(visitedCount>=128){limited=1;return}
  if(d in running && d!=root)related[d]=1
  walk(d,depth+1)
 }
}
FILENAME==ARGV[1]{
 if(/^P:/)name=substr($0,3)
 else if(/^V:/)version=substr($0,3)
 else if(/^D:/)dep=substr($0,3)
 else if(/^$/)save()
 next
}
{
 if(!finished){save();finished=1}
 if($3 in byVersion)running[byVersion[$3]]=1
}
END{
 printf "{\"package_dependencies\":["
 for(root in running){
  if(out>=24){omitted++;continue}
  delete visited;delete related;visitedCount=0;unresolved=0;limited=0;visited[root]=1
  walk(root,0)
  printf "%s{\"package\":\"%s\",\"running_dependencies\":[",out++?",":"",full[root]
  n=0;excluded=0
  for(k in related){
   if(n>=12){excluded++;continue}
   printf "%s\"%s\"",n++?",":"",full[k]
  }
  printf "],\"resolved_package_count\":%d,\"unresolved_references\":%d,\"limited\":%s}",visitedCount,unresolved,(limited||excluded?"true":"false")
 }
 printf "],\"package_dependency_omitted\":%d}\n",omitted
}
