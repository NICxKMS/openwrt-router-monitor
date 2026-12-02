# APK installed database: P/V/D fields only. No file lists, configuration or addresses.
# Resolve only real installed names. Virtual/ambiguous dependencies remain unresolved.
function safe(s){return s~/^[a-zA-Z0-9_.:+@~-]+$/&&length(s)<=80}
function save(){
 if(safe(name)&&safe(version)&&length(name)+length(version)+1<=160&&packages<1024){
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
# Stable ordering prevents false structural changes after hash iteration
# differences. Select complete rows within a conservative source budget.
function ordered_insert(a,n,k, i){
 for(i=n;i>1&&a[i-1]>k;i--)a[i]=a[i-1]
 a[i]=k
}
END{
 if(!max_bytes)max_bytes=10500
 for(k in running){
  root_count++
  if(nroots<24)ordered_insert(roots,++nroots,k)
  else if(k<roots[24])ordered_insert(roots,24,k)
 }
 omitted=root_count-nroots
 header="{\"package_dependencies\":["
 printf "%s",header
 used=length(header)
 for(i=1;i<=nroots;i++){
  root=roots[i]
  if(budget_full){omitted++;continue}
  delete visited;delete related;delete sorted
  visitedCount=0;unresolved=0;limited=0;visited[root]=1
  walk(root,0)
  n=0;for(k in related)ordered_insert(sorted,++n,k)
  row=sprintf("{\"package\":\"%s\",\"running_dependencies\":[",full[root])
  for(j=1;j<=n&&j<=12;j++)row=row sprintf("%s\"%s\"",j>1?",":"",full[sorted[j]])
  row=row sprintf("],\"resolved_package_count\":%d,\"unresolved_references\":%d,\"limited\":%s}",visitedCount,unresolved,(limited||n>12?"true":"false"))
  # Reserve ample room for the closing object and omission count.
  if(used+length(row)+1+64>max_bytes){omitted++;budget_full=1;continue}
  printf "%s%s",out++?",":"",row
  used+=length(row)+1
 }
 printf "],\"package_dependency_omitted\":%d}\n",omitted
}
