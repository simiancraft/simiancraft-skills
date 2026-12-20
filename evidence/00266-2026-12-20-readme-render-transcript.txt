head: d494b62f74fec128aa2292fe2955dcf7f09947c9

== A. the change to README.md ==
$ git diff --numstat HEAD~1 HEAD
4	0	README.md
-	-	assets/receipt-camera-mask.gif
added lines in README.md, blank ones included: 4; removed: 0
lines 7 to 13 of README.md at the head (9 to 12 are the added ones):
   7  Curated Claude Code skills and agents from [simiancraft](https://github.com/simiancraft). Most skill collections are grab bags. This one has a spine:  [cut here; full line in the diff]
   8  
   9  ![Three looping panels from one headless browser run: the fake camera feed showing the person fixture on a gray ground, the white-on-black segmentatio [cut here; full line in the diff]
  10  
  11  *This README's own receipt: one headless Chromium run in [`playwright-camera-mask-testing`](skills/playwright-camera-mask-testing/SKILL.md)'s person m [cut here; full line in the diff]
  12  
  13  ## Install
caption: lines starting with * between the image and the next heading: 1

== B. the three skills the caption links to exist at the head ==
  present  skills/playwright-camera-mask-testing/SKILL.md
  present  skills/playwright-gif-capture/SKILL.md
  present  skills/asset-optimization/SKILL.md

== C. GitHub's own rendering of README.md at that commit ==
$ gh api "repos/simiancraft/simiancraft-skills/readme?ref=d494b62f74fec128aa2292fe2955dcf7f09947c9" -H "Accept: application/vnd.github.html"
blocks around the image, in document order:
  block  3 <p>          (no text)
  block  4 <p>          Curated Claude Code skills and agents from simiancraft. Most skill collections are grab bags. This one has a s [cut]
  block  5 <p> IMAGE    (no text)
  block  6 <p> CAPTION  This README's own receipt: one headless Chromium run in playwright-camera-mask-testing's person mode, with the [cut]
  block  7 <h2>          Install
block count before the image: 4 (so the image is block 5 of 38)
image src as rendered: assets/receipt-camera-mask.gif
image alt as rendered (286 characters): Three looping panels from one headless browser run: the fake camera feed showing the person fixture on a gray ground, the white-on-black segmentation mask the model returned for that frame, and the person composited over a rotating pink and yellow sunburst that replaced the background.
caption block: <p>, 1 <em> element(s), 301 characters, links:
  skills/playwright-camera-mask-testing/SKILL.md
  skills/playwright-gif-capture/SKILL.md
  skills/asset-optimization/SKILL.md
caption text as rendered: This README's own receipt: one headless Chromium run in playwright-camera-mask-testing's person mode, with the shipped fixture as the camera and MediaPipe selfie segmentation masking every frame on a scratch page; captured frame by frame with playwright-gif-capture, and shrunk per asset-optimization.

== D. the same file on github.com at that commit, signed out (06-page.mjs) ==
$ SHA=d494b62f74fec128aa2292fe2955dcf7f09947c9 OUT=<scratch>/readme node 06-page.mjs
browser 161.0.8219.4 | https://github.com/simiancraft/simiancraft-skills/blob/d494b62f74fec128aa2292fe2955dcf7f09947c9/README.md
[light] http 200
[light] image src attribute: /simiancraft/simiancraft-skills/raw/d494b62f74fec128aa2292fe2955dcf7f09947c9/assets/receipt-camera-mask.gif
[light] image loaded from: https://github.com/simiancraft/simiancraft-skills/raw/d494b62f74fec128aa2292fe2955dcf7f09947c9/assets/receipt-camera-mask.gif
[light] natural size 840x238, shown at 681x193, alt text 286 characters, wrapped in <animated-image>
[light] distinct images among 12 screenshots of the element, 120 ms apart: 12
[light] next block: 1 <em>, links ["/simiancraft/simiancraft-skills/blob/d494b62f74fec128aa2292fe2955dcf7f09947c9/skills/playwright-camera-mask-testing/SKILL.md","/simiancraft/simiancraft-skills/blob/d494b62f74fec128aa2292fe2955dcf7f09947c9/skills/playwright-gif-capture/SKILL.md","/simiancraft/simiancraft-skills/blob/d494b62f74fec128aa2292fe2955dcf7f09947c9/skills/asset-optimization/SKILL.md"], begins "This README's own receipt: one headless Chromium run in play"
[light] Install heading sits 648 px below the top of the document
[dark] http 200
[dark] image src attribute: /simiancraft/simiancraft-skills/raw/d494b62f74fec128aa2292fe2955dcf7f09947c9/assets/receipt-camera-mask.gif
[dark] image loaded from: https://github.com/simiancraft/simiancraft-skills/raw/d494b62f74fec128aa2292fe2955dcf7f09947c9/assets/receipt-camera-mask.gif
[dark] natural size 840x238, shown at 681x193, alt text 286 characters, wrapped in <animated-image>
[dark] distinct images among 12 screenshots of the element, 120 ms apart: 12
[dark] next block: 1 <em>, links ["/simiancraft/simiancraft-skills/blob/d494b62f74fec128aa2292fe2955dcf7f09947c9/skills/playwright-camera-mask-testing/SKILL.md","/simiancraft/simiancraft-skills/blob/d494b62f74fec128aa2292fe2955dcf7f09947c9/skills/playwright-gif-capture/SKILL.md","/simiancraft/simiancraft-skills/blob/d494b62f74fec128aa2292fe2955dcf7f09947c9/skills/asset-optimization/SKILL.md"], begins "This README's own receipt: one headless Chromium run in play"
[dark] Install heading sits 648 px below the top of the document
[size] file view, window 1100 px wide: image drawn at 681x193
[size] file view, window 1600 px wide: image drawn at 840x238
[size] repository front page at that commit, window 1100 px wide: image drawn at 658x186
[size] repository front page at that commit, window 1600 px wide: image drawn at 838x237

== E. the bytes GitHub serves at the address the page loaded the image from ==
$ curl -sL https://github.com/simiancraft/simiancraft-skills/raw/d494b62f74fec128aa2292fe2955dcf7f09947c9/assets/receipt-camera-mask.gif | sha256sum
http status, content type, bytes: 200 image/gif 291246
served:    fcb34a35a12e24c964c06bf55e0be84c9438882668358c2c58af1012895891f0
committed: fcb34a35a12e24c964c06bf55e0be84c9438882668358c2c58af1012895891f0
