# git-record-tally.awk: tallies the lines a recording git wrote (parent process, working directory,
# GIT_DIR, GIT_COMMON_DIR, GIT_WORK_TREE, arguments; tab separated). -v main=<name of the main
# checkout's directory>; lanes are <work>/lanes/issue-<n> beside it.
function where(cwd) {
  if (cwd ~ /\/lanes\/issue-[0-9]+$/) return "a lane";
  if (cwd ~ /\/lanes\/issue-[0-9]+\//) return "below a lane";
  if (cwd ~ "/" main "$") return "the main checkout";
  return "elsewhere";
}
function bound(d, c, w,   n) {
  n = (d != "") + (c != "") + (w != "");
  return n == 3 ? "all three" : (n == 0 ? "none" : "SOME (" n ")");
}
function shape(args,   a, n, i, out) {
  gsub(/[0-9a-f]{40}/, "<commit>", args);
  gsub(/\/tmp\/[^ ]*\/lanes\/issue-7/, "<lane>", args);
  gsub("/tmp/[^ ]*/" main, "<repo>", args);
  gsub(/\/tmp\/[^ ]*/, "<work path>", args);
  n = split(args, a, " ");
  out = a[1];
  for (i = 2; i <= n && i <= 4; i++) out = out " " a[i];
  if (n > 4) out = out " ...";
  return out;
}
{
  who = ($1 == "bun") ? "the driver" : "another process (" $1 ")";
  key = who "\t" where($2) "\t" bound($3, $4, $5);
  total[key]++;
  if ($1 == "bun") { shapes[where($2) "\t" bound($3, $4, $5) "\t" shape($6)]++; }
  if ($1 == "bun" && where($2) == "a lane" && bound($3, $4, $5) == "all three") {
    lane = $2; repo = $2; sub(/\/lanes\/issue-[0-9]+$/, "/" main, repo);
    name = $2; sub(/^.*\//, "", name);
    ok = ($5 == lane && $4 == repo "/.git" && $3 == repo "/.git/worktrees/" name);
    if (ok) right++; else { wrong++; print "  UNEXPECTED VALUES: " $0; }
  }
}
END {
  print "by caller, working directory, and how many of the three variables were set:";
  for (k in total) { split(k, p, "\t"); printf "  %4d  %-28s in %-18s variables: %s\n", total[k], p[1], p[2], p[3] | "sort -k2"; }
  close("sort -k2");
  print "";
  printf "driver calls in a lane with all three set, where GIT_WORK_TREE is the lane, GIT_DIR is <repo>/.git/worktrees/<lane name>, and GIT_COMMON_DIR is <repo>/.git: %d; with other values: %d\n", right, wrong + 0;
  print "";
  print "calls of the driver by shape (first four words; commits and temporary paths by name):";
  for (k in shapes) { split(k, p, "\t"); printf "  %4d  in %-18s variables: %-10s git %s\n", shapes[k], p[1], p[2], p[3] | "sort -k3,3 -k5,5 -k7"; }
  close("sort -k3,3 -k5,5 -k7");
}
