# VermilionVoid Editor

A local editor for [VermilionVoid Personal Homepage](https://github.com/zhenan-li/VermilionVoid-PersonalHomepageFork). Edit bilingual posts, thoughts, your timeline, and site settings. Preview changes and publish via Git.

Requires Node.js 22.12+, pnpm, and Git.

On Windows, double-click `start-editor.bat`. Or run these commands in the editor folder.

```sh
pnpm install
pnpm build
pnpm start
```

Open [localhost:4310](http://127.0.0.1:4310/) and enter the full path to your local site repository. Run `pnpm install` in that repository before previewing or publishing.
