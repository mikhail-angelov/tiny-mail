import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { buildSync } from "esbuild";
import instrument from "istanbul-lib-instrument";
import coverage from "istanbul-lib-coverage";
import report from "istanbul-lib-report";
import reports from "istanbul-reports";

const root = process.cwd();
const output = resolve("coverage");
mkdirSync(output, {recursive:true});
const work = mkdtempSync(join(output, "run-"));
const goData = join(work,"counters");
const profiles = join(work,"profiles");
const cached = coverage.createCoverageMap({});
const run = (file,args,cwd=work,env=process.env) =>
  execFileSync(file,args,{cwd,env,stdio:"inherit"});

function instrumentSources() {
  const meter = instrument.createInstrumenter({
    esModules:true,parserPlugins:["typescript","jsx","topLevelAwait"],
    coverageGlobalScope:"globalThis",coverageGlobalScopeFunc:false
  });
  cpSync("tsconfig.base.json",join(work,"tsconfig.base.json"));
  cpSync("tsconfig.json",join(work,"tsconfig.json"));
  cpSync("src",join(work,"src"),{recursive:true});
  cpSync("tests",join(work,"tests"),{recursive:true});
  for (const name of readdirSync("src",{recursive:true})) {
    if (!name.match(/\.tsx?$/) || name.endsWith(".d.ts")) continue;
    const path = resolve("src",name);
    const code = meter.instrumentSync(readFileSync(path,"utf8"),path);
    const metadata = meter.lastFileCoverage();
    if (!Object.keys(metadata.statementMap).length) continue; // interfaces only
    cached.addFileCoverage(metadata); // includes modules no test imports
    writeFileSync(join(work,"src",name),code);
  }
}

function collect() {
  mkdirSync(profiles);
  mkdirSync(goData);
  mkdirSync(join(work,"executables"));
  mkdirSync(join(work,".build"));
  run("go",["test","-c","-o",join(work,".build/bridge-test"),"."],"imap");
  run("go",["test","-count=1","-covermode=atomic","-cover","./...","-args","-test.gocoverdir="+goData],"imap");
  run("go",["build","-cover","-covermode=atomic","-o",join(work,"executables/mail-sync"),"."],"imap");
  run("go",["build","-cover","-covermode=atomic","-o",join(work,"executables/tiny-mail-mcp"),"./cmd/tiny-mail-mcp"],"imap");

  writeFileSync(join(work,"save.mjs"),`
    import { writeFileSync } from "node:fs";
    process.on("exit",()=> {
      if (globalThis.__coverage__) writeFileSync("profiles/"+process.pid+".json",JSON.stringify(globalThis.__coverage__));
    });
  `);
  const tests = readdirSync("tests").filter(name=>name.endsWith(".test.ts"));
  run(process.execPath,["--import","./save.mjs","--test",...tests.map(name=>join("tests",name))]);

  for (const entry of ["storage","backend"]) {
    buildSync({
      absWorkingDir:work,entryPoints:["tests/"+entry+".ts"],bundle:true,format:"esm",
      platform:"neutral",external:["tjs:*"],outfile:entry+".mjs",
      footer:{js:`await tjs.writeFile("profiles/${entry}.json",new TextEncoder().encode(JSON.stringify(globalThis.__coverage__))); tjs.exit(0);`}
    });
    run(process.env.TJS,["run",entry+".mjs"],work,{...process.env,GOCOVERDIR:goData});
  }
  for(const name of readdirSync(profiles)) {
    cached.merge(JSON.parse(readFileSync(join(profiles,name),"utf8")));
  }
}

function check(label,hit,total,minimum) {
  const ok = total>0 && hit*100>=minimum*total;
  console.log(`${label}: ${hit}/${total} (${(100*hit/total).toFixed(2)}%), minimum ${minimum}% ${ok?"OK":"FAIL"}`);
  if (!ok) process.exitCode = 1;
}

function summarize() {
  const context = report.createContext({dir:join(output,"typescript"),coverageMap:cached});
  for (const format of ["html","text","json-summary"]) reports.create(format).execute(context);
  for (const [label,folder,min] of [
    ["TypeScript backend","backend",85],
    ["TypeScript services","frontend/services",70],
    ["TypeScript UI","frontend",70]
  ]) {
    const group = coverage.createCoverageMap({});
    for (const file of cached.files()) {
      if (folder==="frontend" && file.startsWith(join(root,"src/frontend/services/"))) continue;
      if (file.startsWith(join(root,"src",folder)+"/")) group.addFileCoverage(cached.fileCoverageFor(file));
    }
    const {covered,total} = group.getCoverageSummary().lines;
    check(label+" lines",covered,total,min);
  }
  const goProfile = join(output,"go.out");
  run("go",["tool","covdata","textfmt","-i="+goData,"-o="+goProfile]);
  run("go",["tool","cover","-html="+goProfile,"-o="+join(output,"go.html")],"imap");
  let hit=0,total=0;
  for (const line of readFileSync(goProfile,"utf8").trim().split("\n").slice(1)) {
    const [,count,visits] = line.split(" ");
    total += Number(count);
    if (Number(visits)>0) hit += Number(count);
  }
  check("Go statements",hit,total,85);
}

try {
  instrumentSources();
  collect();
  summarize();
} finally {
  rmSync(work,{recursive:true,force:true});
}
