import assert from "node:assert/strict";
import test from "node:test";
import { documentPage, publicationNavigation, siteConfiguration } from "../src/index.ts";

test("VitePress navigation uses the nearest committed configuration and resolves one physical target", () => {
  const outer = "manual/intro.md", inner = "manual/sdk/start.md";
  const files = [outer,inner,"manual/.vitepress/config/index.ts","manual/sdk/.vitepress/config.mts",
    "manual/index.md","manual/install.md","manual/reference/index.md","manual/sdk/install.md","manual/public/handout.pdf",
    "manual/step one.md","manual/public/download.md","manual/sdk/public/logo.svg","README.md"];
  const nav=publicationNavigation(files);
  assert.deepEqual(siteConfiguration("manual/.vitepress/config/index.ts"),{format:"vitepress",root:"manual"});
  assert.equal(siteConfiguration("manual/.vitepress/config/other.ts"),undefined);
  assert.deepEqual(nav.rootFor(inner),{format:"vitepress",root:"manual/sdk"});
  assert.equal(nav.rootFor("README.md"),null);
  assert.deepEqual(nav.resolve(outer,"/"),{path:"manual/index.md",anchor:null,status:"page"});
  assert.deepEqual(nav.resolve(outer,"./install"),{path:"manual/install.md",anchor:null,status:"page"});
  assert.deepEqual(nav.resolve(outer,"/reference/"),{path:"manual/reference/index.md",anchor:null,status:"page"});
  assert.deepEqual(nav.resolve(outer,"/reference/index.html"),{path:"manual/reference/index.md",anchor:null,status:"page"});
  assert.deepEqual(nav.resolve(inner,"/install.html?mode=fast#ready"),{path:"manual/sdk/install.md",anchor:"ready",status:"page"});
  assert.deepEqual(nav.resolve(outer,"./step%20one.md#%C3%A9"),{path:"manual/step one.md",anchor:"é",status:"page"});
  assert.deepEqual(nav.resolve(inner,"#permissions"),{path:inner,anchor:"permissions",status:"page"});
  assert.deepEqual(nav.resolve(outer,"/handout.pdf"),{path:"manual/public/handout.pdf",anchor:null,status:"asset"});
  assert.deepEqual(nav.resolve(outer,"/download.md"),{path:"manual/public/download.md",anchor:null,status:"asset"});
  assert.deepEqual(nav.resolve(inner,"/logo.svg"),{path:"manual/sdk/public/logo.svg",anchor:null,status:"asset"});
  for (const target of ["../install","%2e%2e/install.md","/../install.md","./../intro.md"])
    assert.equal(nav.resolve(inner,target).status,"unverified",target);
  assert.equal(nav.resolve(outer,"./sdk/install.md").status,"unverified");
  assert.equal(nav.resolve("README.md","./manual/sdk/install.md").path,"manual/sdk/install.md");
});

test("ambiguous, unsafe, outside-scope and dynamic destinations never become a guessed page or confirmed missing file", () => {
  const source="docs/start.md";
  const files=[source,"docs/.vitepress/config.js","docs/setup.md","docs/setup/index.md","docs/themes.html","docs/themes.md",
    "docs/hidden.md","docs/private-index/index.md","docs/.env","docs/[slug].md","docs/public/asset.json","docs/asset.json"];
  const nav=publicationNavigation(files,{allowed:p=>!p.startsWith("docs/hidden") && !p.startsWith("docs/private-index")});
  for(const target of ["./setup","./themes.html","/asset.json","./hidden","./hidden.md","./private-index/",
    "./.env","/no-configured-route","./absent.html","/unknown.md","./[slug]","./[slug].md","./folder/",
    "data:text/html,bad","javascript:alert(1)","//host/a","./x%2Fy.md","./%252e%252e/file.md","./in%5Cout","./%GG",
    "#%00","./x%00.md","../outside.md","./\u202eescape.md"]) {
    assert.equal(nav.resolve(source,target).status,"unverified",target);
  }
  assert.equal(nav.resolve(source,"./setup/").path,"docs/setup/index.md");
  assert.equal(nav.resolve(source,"./setup.md").path,"docs/setup.md");
  assert.equal(nav.resolve(source,"absent.md").status,"missing");
  assert.equal(nav.resolve(source,"mailto:docs@example.org").status,"external");
  assert.equal(nav.resolve(source,"https://example.org/doc#section").status,"external");
  assert.equal(nav.resolve("untracked.md","#foo").status,"unverified");
  const partial=publicationNavigation(files,{complete:false});
  assert.equal(partial.resolve(source,"absent.md").status,"unverified");
  assert.equal(partial.resolve(source,"setup.md").path,"docs/setup.md");
  const unspecialized=publicationNavigation(["docs/conf.py","docs/.vitepress/config.js",source,"docs/chapter.md"]);
  assert.equal(unspecialized.rootFor(source)?.format,"ambiguous");
  assert.equal(unspecialized.resolve(source,"chapter").status,"unverified");
  assert.equal(unspecialized.resolve(source,"chapter.md").path,"docs/chapter.md");
});

test("reference uses follow CommonMark definitions at their occurrence line and wiki display labels point to the named page", () => {
  const file="Home.md";
  const text=[
    "---","unused: '[Link][guide]'","---","# Home",
    "[First][How TO]","[how to][]","[HOW to]","[absent]","",
    "[how to]:","  <./Install.md#dependencies> \"Install\"","[how to]: ./Wrong.md","[unused]: ./Never.md","",
    "[[Getting Started|Open setup]]","","`[[Inline]]`","",
    "~~~markdown","[sample][how to]","[hidden]: ./Invisible.md","~~~","",
    "![a diagram][how to]",
  ].join("\r\n");
  const nav=publicationNavigation([file,"Install.md","Wrong.md","Getting-Started.md"]);
  assert.deepEqual(nav.rootFor(file),{format:"wiki",root:""});
  const page=documentPage(file,text,nav);
  assert.deepEqual(page.links.map(l=>[l.label,l.path,l.anchor,l.line]),[
    ["First","Install.md","dependencies",5],["how to","Install.md","dependencies",6],
    ["HOW to","Install.md","dependencies",7],["Open setup","Getting-Started.md",null,15],
  ]);
  assert.equal(nav.resolve(file,"/").path,"Home.md");
});

test("publication outlines retain explicit anchors and derive VitePress slugs from visible text", () => {
  const source="docs/index.md";
  const nav=publicationNavigation(["docs/.vitepress/config/index.mts",source]);
  const text=["# 2. Über `client_key`", "## Configure the [SDK](./sdk.md)", "## Configure the SDK",
    "## Retry **later** {#manual-retry}", "Underlined", "----------"].join("\n");
  const page=documentPage(source,text,nav);
  assert.deepEqual(page.headings.map(h=>[h.title,h.anchor,h.line]),[
    ["2. Über client_key","_2-uber-client-key",1],["Configure the SDK","configure-the-sdk",2],
    ["Configure the SDK","configure-the-sdk-1",3],["Retry later","manual-retry",4],["Underlined","underlined",5],
  ]);
});

test("VitePress dotted routes and relative public files follow the installed renderer’s URL semantics", () => {
  const source="site/index.md", nested="site/guide/start.md";
  const files=[source,nested,"site/.vitepress/config.ts","site/release.v1.md","site/release.v2","site/public/icon.png",
    "site/public/guide/photo.webp","site/public/standalone.v3.html","site/guide/config.md"];
  const nav=publicationNavigation(files);
  assert.equal(nav.resolve(source,"./release.v1").path,"site/release.v1.md");
  assert.equal(nav.resolve(nested,"../release.v1#updates").path,"site/release.v1.md");
  assert.equal(nav.resolve(source,"./standalone.v3").path,"site/public/standalone.v3.html");
  assert.equal(nav.resolve(source,"./release.v2").status,"unverified");
  assert.equal(nav.resolve(source,"./missing.v9").status,"unverified");
  assert.equal(nav.resolve(nested,"./photo.webp").path,"site/public/guide/photo.webp");
  assert.equal(nav.resolve(nested,"../icon.png").path,"site/public/icon.png");
  assert.equal(nav.resolve(source,"./icon.png").status,"asset");
  assert.equal(nav.resolve(nested,"./absent.png").status,"missing");
  assert.equal(publicationNavigation([...files,"site/icon.png"]).resolve(source,"./icon.png").status,"unverified");
  assert.equal(publicationNavigation([...files,"site/public/release.v1.html"]).resolve(source,"./release.v1").status,"unverified");
  assert.deepEqual(documentPage(nested,"See [[config]].",nav).links,[]);
  // In ordinary Markdown, the inner brackets may still have an actual reference definition.
  assert.equal(documentPage(nested,"See [[label]].\n\n[label]: ./config.md",nav).links[0]?.path,"site/guide/config.md");
  assert.deepEqual(documentPage("README.md","See [[config.md]].",["README.md","config.md"]).links,[]);
  assert.equal(documentPage("Home.md","See [[config]].",["Home.md","config.md"]).links[0]?.path,"config.md");
});

test("tracked directories with suffix-like names are not confirmed missing files", () => {
  const nav=publicationNavigation(["README.md",".github/workflows/build.yml","docs/v1.0/index.txt"]);
  assert.equal(nav.resolve("README.md","./.github").status,"unverified");
  assert.equal(nav.resolve("README.md","./docs/v1.0").status,"unverified");
});
