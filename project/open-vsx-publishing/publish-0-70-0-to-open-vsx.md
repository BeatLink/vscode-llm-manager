# Publish 0.70.0 to Open VSX

## Goal

Not before 2027-01-04: Open VSX has paused publishing, and Eclipse resumes its services progressively from that day.

- Check that publishing is open again: https://www.eclipsestatus.io, the banner on open-vsx.org, and EclipseFdn/open-vsx.org#18256. While it is paused, the workflow fails with a message that the publisher agreement is not signed. It is signed; the message is misleading.
- Run the workflow by hand: `gh workflow run open-vsx.yml -f tag=v0.70.0`. The owner has approved this run. If a newer release is out by then and is not on Open VSX, publish that one instead.
- 0.67.0 to 0.69.0 are skipped.

Done when https://open-vsx.org/api/beatlink/vscode-llm-manager shows 0.70.0 or newer as its version.
