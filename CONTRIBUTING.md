# Contributing to Yogurt

Thanks for wanting to help. A few things make a pull request easy to say yes to.

## Before you start

- **Bug fixes** are welcome any time.
- **Features and support for other apps:** open an issue first. We keep Yogurt small on purpose, and we'd rather talk it over than turn down finished work.
- To build and run Yogurt, see [Build and run locally](docs/building.md).

## What every pull request needs

1. **Screenshots.** For anything a person can see, add screenshots or a short recording, before and after. A change nobody can see (a crash fix, a speed-up) needs none; say so.
2. **Manual testing.** Run Yogurt with your change and use it the way a person would. Under a "Manual testing" heading, write what you did, on which computer and system, and what happened. Passing tests are not enough, and "should work" is not testing.
3. **Tests** for the logic you changed, where the code has tests around it. End-to-end tests check what a person can do: a control is there and works, the right text shows, a recording saves. Don't check in tests of how something looks or moves (animation timing, fades, pixel positions, "stays centred", screenshots): they break on every design change and slow CI without catching bugs. Keep those local if they help you.
4. **One thing per pull request**, with a short description in your own words of what changed and why.

## No AI slop

Use whatever tools you like to write code. You are still the author: read every line, understand it, run it, and test it by hand before you open the pull request. Pull requests that are generated and sent without that, with made-up testing notes, invented details or descriptions nobody read, are closed.
