**v3.24.0** - 2026-12-23

- **Summary**

  Follow your agent's work in order, even when several tools run at once. Start a new chat with the previous conversation's preview closed.

- **Improvements**

  - See when your agent is still thinking and spot file preparation in the expanded activity list (#4014)

- **Bug Fixes**

  - See each tool above the progress update that followed it, even when its result arrives later (#4014)
  - Keep file and reasoning previews in the conversation where you opened them (#4014)
  - Press Escape to dismiss a list or tooltip without closing the side panel or interrupting a guided tour (#4018)

- **Deployment note**

  A normal Helm upgrade may restart pods. Check your metrics targets afterwards. The operator guide covers the optional setup for agents that store their history in a separate database.

**v3.23.0** - 2026-12-22

- **Summary**

  Follow your agent's progress during long tasks and open its work steps when you need more detail. Use your own sign-in for compatible external tools and create presentations with approved company images.

- **Features**

  - Connect compatible external tools from chat with your own account or your organization's single sign-on, where configured (#3869, #3993)
  - Add a shared or agent-specific image library so the presentation builder can find and place company images in slides (#3874)
  - Export team, agent and usage inventories as Excel workbooks from Compliance with the appropriate platform role (#3932)

- **Improvements**

  - Follow tool activity and agent updates in chat, then expand Work steps to inspect recorded reasoning and individual attempts (#3968, #3982)

- **Bug Fixes**

  - See which Word templates were blocked by content policy and why, so you can remove them and finish setup (#3949)
  - Get a context-limit message when a conversation or its tool results exceed the model's input budget (#3962)
  - See normalized display names when the identity provider sends irregular capitalization (#3995)

- **Deployment note**

  Run the Runtime migration, review OpenFGA model selection, and update the Control Plane and presentation preparation workers before routing traffic to the new Runtime. Follow the operator guide for the rollout order and optional external-tool sign-in setup.

**v3.22.0** - 2026-12-16

- **Summary**

  Find past answers by searching the conversations in your current space. Create and revise draw.io diagrams and formatted Excel workbooks directly in chat.

- **Features**

  - Search messages and replies in your current space and jump to a matching passage (#3880)
  - Create, edit and undo changes to draw.io diagrams in chat, and download any delivered version where the tool is available (#3867)
  - Generate Excel workbooks with merged titles, colors and borders, and preview up to 2,000 rows per sheet (#3926)
  - Use `/new`, `/fork` and `/clear` in managed chat to start fresh, branch from the latest reply or delete the current conversation (#3899)
  - Use `/` or `$` to insert prompts and skills in the same message (#3897)
  - Keep platform-required tools active on eligible agents while customizing their settings and files (#3877, #3893)

- **Improvements**

  - Find agents, prompts and, where enabled, usage trends and activity in the redesigned advanced Home layout (#3842)
  - Expand a generated-file preview across the conversation and restore the split view when done (#3934)
  - Read clearer tool details in conversation traces, including document names and progress through long reads (#3885, #3917, #3924)

- **Bug Fixes**

  - Erase generated Office files and previews with deleted managed conversations according to the space's retention policy (#3899)
  - Keep attachment previews available after upload without an extra truncation alert (#3921)
  - See thinking again in managed chat with compatible models that stream reasoning (#3919)
  - Keep the agent heading centered on the classic Home layout (#3882)

- **Deployment note**

  Verify the Control Plane service credentials, upgrade Knowledge Flow first, and run the Control Plane and Runtime migrations before rolling out the remaining services. Follow the operator guide before granting Technical diagrams or enabling automatic tool activation.

**v3.21.0** - 2026-12-10

- **Summary**

  Explore a different direction in chat by branching from a reply and keeping the files shared up to that point. Preview images inline and ask compatible agents about visual details in follow-up messages.

- **Features**

  - Start a new conversation from an eligible reply and keep its attachments and supported Office drafts (#3769, #3861)
  - Preview images in chat and ask compatible agents about their visual details in later messages (#3496)
  - Use `/handoff` to prepare a note you can paste into another conversation to continue your work (#3849)

- **Improvements**

  - Add web research directly from the Simple agent setup form (#3853)
  - See changed passages at a glance when an agent proposes a team wiki edit (#3782)
  - Find out which guided tours are new and how to get future suggestions from your profile (#3794, #3780)
  - See greetings that match your local time on Home and in new chats (#3821)
  - Keep your trace filters, export selected traces and navigate a clearer conversation trace inspector (#3802, #3846)
  - See folder paths, attachment origins and original filenames in document references (#3801, #3841)

- **Bug Fixes**

  - See a clear notice when a conversation link is unavailable (#3827)
  - Keep the conversation going when an agent cannot access a resource (#3844)
  - See properly shaped areas on chat maps when coordinates arrive out of order (#3825)
  - Get your signed-in name when you ask an agent who you are (#3798)

- **Deployment note**

  Follow the operator guide to pause file and Office editing activity, run the Control Plane and Runtime migrations, and upgrade the affected services before resuming traffic.

**v3.20.0** - 2026-12-03

- **Summary**

  Get started with guided tours and get more detail from the images you share. Administrators gain more control over web research and better ways to investigate conversations.

- **Features**

  - Follow guided tours and discover new ones from your profile (#3674, #3780)
  - Get detailed descriptions of images uploaded to chat or Resources (#3496)
  - Set daily or monthly web research limits and see when they reset (#3755)

- **Improvements**

  - Rename conversations directly from their title (#3780)
  - See when a model's content policy blocked a reply (#3723)
  - Inspect masked conversation traces and export all results matching a filter (#3665, #3715, #3756)
  - Find generated Word downloads by document title and see your name on Excel and Word files you create or download (#3751)
  - Let agents use your signed-in name and email when a task needs them (#3768)

- **Bug Fixes**

  - Tell when a chat connection was interrupted or a reply was stopped (#3692)
  - Keep resource table columns within readable widths when resizing them (#3741)
  - See the current result when you run an admin self-test (#3746)

- **Deployment note**

  Apply the Control Plane and Runtime migrations before rolling out the updated services. If your deployment sets web research quota keys ending in `_per_day`, rename them as described in the operator guide before upgrading.

**v3.19.0** - 2026-11-27

- **Summary**

  Creating an agent takes fewer clicks when one template is available. Chats keep reasoning visible, and usage figures are clearer and more accurate.

- **Improvements**

  - Open the agent setup form directly when only one template is available (#3727)

- **Bug Fixes**

  - Keep conversations going when an agent calls a tool incorrectly (#2227)
  - Keep reasoning visible after reload, with follow-up chats still working (#3702)
  - Count streamed token usage once in conversation and analytics totals (#3718)
  - Make large token counts readable in personal usage charts (#3721)

- **Deployment note**

  To retain reasoning across turns on custom Mistral endpoints, enable the new profile option. Standard deployments need no extra step.

**v3.18.1** - 2026-11-27

- **Summary**

  Word documents generated from templates now have a working PDF preview. You can review the result before downloading it.

- **Bug Fixes**

  - Open PDF previews for documents generated from Word templates (#3705)

**v3.18.0** - 2026-11-26

- **Summary**

  Create and revise Excel files in chat. Resources are easier to browse, and support can identify and contact the owner of a conversation trace.

- **Features**

  - Create, preview, download and revise Excel files in chat when enabled by an administrator (#3208)
  - Give agents the current UTC date automatically (#3178)
  - Help support identify and contact the owner of a conversation trace (#3663)

- **Improvements**

  - Browse Resources with remembered file browser visibility and easier table selection (#3682)
  - Find a way home or reload when a page fails to open (#3679)

- **Bug Fixes**

  - Keep chat usable when messages are queued (#3678)

- **Deployment note**

  Apply the database migrations before serving the updated app. Excel creation is optional. If agent instructions use `{today}`, remove it; the text is no longer replaced.

**v3.17.0** - 2026-11-24

- **Summary**

  Administrators can approve access by email before a person's first sign-in. Themes can follow a daily light and dark schedule. Home search stays usable while team information is unavailable.

- **Features**

  - Preapprove access by email and remove redundant access exceptions (#3543)
  - Preview a theme at different local times and schedule its light and dark appearance (#3639)

- **Improvements**

  - Copy error details from a failed page to share with support (#3632)
  - Clarify that Word templates come from an agent's configured library (#3646)

- **Security**

  - Apply the frontend security update for CVE-2026-123007 (#3657)

- **Bug Fixes**

  - Keep Home search usable when team information is temporarily unavailable (#3658)
  - Open version history for agent rules that have never been saved (#3651)

- **Deployment note**

  Apply the platform access database migration before rolling out the backends. The theme schedule is optional; follow the operator guide to enable it.

**v3.16.0** - 2026-11-23

- **Summary**

  Create a library of Word templates and use them to prepare documents in chat. Chat maps and file details are easier to use, and files attached before sending a message stay visible in the conversation.

- **Features**

  - Manage Word templates for an agent, then fill, edit, preview and download documents in chat (#3357)

- **Bug Fixes**

  - Keep chat maps correctly proportioned and readable in dark mode (#3638, #3644)
  - Show files attached before sending a message in the conversation's file list (#3633)
  - Cover the chat composer when opening a source detail dialog (#3631)

- **Deployment note**

  The standard rollout applies the Word template database migration. Custom deployments must configure its preparation worker and service connections; see the operator guide.

**v3.15.0** - 2026-11-23

- **Summary**

  Explore query results as charts directly in chat and browse nested folders from the resource workspace. Fred support can review more of what happened during long conversations.

- **Features**

  - Turn SQL query results into charts in chat, inspect the underlying rows, and export the results (#3592)
  - Browse the resource folder tree, select multiple rows, and double-click a folder or file to open it (#3603)

- **Improvements**

  - Retain more diagnostic evidence during long conversations and let support inspect it in smaller sections (#3618)
  - Give the greeting more space on the advanced home page with a smaller logo (#3623)

- **Bug Fixes**

  - Show each tool call under the task that ran it in the conversation trace (#3616)
  - Keep generated files downloadable and include sources from delegated research in the final answer (#3219)

- **Deployment note**

  Apply the Control Plane database migration. If conversation trace capture is enabled, follow the operator guide to pause it during rollout. Older diagnostic payloads become unavailable after the upgrade.

**v3.14.0** - 2026-11-20

- **Summary**

  Share conversation diagnostics with Fred support and withdraw access when needed. Explore location results on maps in chat, and get clearer feedback when an agent cannot read all of a document.

- **Features**

  - Share a conversation through a saved turn or report a failed turn to Fred support (#3594)
  - Explore map results directly in chat, including on networks without internet access (#3590)
  - Investigate failed chat turns and model requests from the platform health dashboard in Grafana (#3566)

- **Improvements**

  - Read full agent names and descriptions when hovering over an agent card (#3602)
  - Get answers from files the agent reads directly, with a notice when it could read only part of a file (#3598)

- **Bug Fixes**

  - Explain when a document could not be read or its text could not be extracted (#3596)
  - Hide analytics pages and widgets when usage metrics are unavailable for the deployment (#3600)

- **Deployment note**

  Follow the operator guide for database migrations, authorization and rollout order. Conversation trace capture and the Grafana investigation dashboard can be enabled separately.

**v3.13.0** - 2026-11-18

- **Summary**

  Administrators can set up a home page with featured agents and a question box. Table query results are easier to inspect, and generated presentations show the correct author.

- **Features**

  - Set up an advanced home page with featured agents, highlights and a question box (#3573)

- **Improvements**

  - Read larger table query results and expand recorded rows as needed (#3527, #3537)
  - Use a compatible remote prediction model to rank document search results (#3574)
  - Show the acting user's name as the author of generated presentations (#3580)

- **Bug Fixes**

  - Keep interface icons visible during browser translation (#3584)

- **Deployment note**

  Deployments with custom table-query settings or carousel themes need the changes in the operator guide. The advanced home and remote reranker can be enabled separately.

**v3.12.0** - 2026-11-16

- **Summary**

  Improve the relevance of document search results by enabling reranking on an agent. Operators can monitor chat and service health together in Grafana.

- **Features**

  - Enable reranking in an agent's advanced document search settings to put more relevant results first (#3536)
  - Monitor chat activity, failures and service errors in a Grafana dashboard with a shared lookback window (#3539, #3561)

- **Improvements**

  - Configure separate credentials for Knowledge Flow's model services while keeping the shared key as a fallback (#3559)
  - Get clearer diagnostics for model provider rejections and trace them with a gateway correlation ID when available (#3542)

- **Bug Fixes**

  - Keep conversations moving when a model sends incomplete information while calling a tool (#3554)
  - Improve table filters for values containing apostrophes (#3545)

- **Deployment note**

  Existing v3.11.1 deployments can upgrade with their current configuration. Follow the operator guide to enable reranking or separate model credentials.

**v3.11.1** - 2026-11-13

- **Summary**

  Platform presentation template uploads now report success correctly. Administrators can enable tabular document reads from HTTPS storage that uses a private certificate authority.

- **Bug Fixes**

  - Upload a platform presentation template without seeing a false error after it succeeds (#3525)
  - Read tabular documents from HTTPS storage using a private certificate authority once it is configured (#3529)

- **Deployment note**

  Normal deployment needs no additional action. Private certificate authority support requires optional setup in the operator guide.

**v3.11.0** - 2026-11-12

- **Summary**

  Send follow-up messages directly in a running conversation and see which files accompanied each message. Explore usage trends and export analytics to Excel. A refreshed layout makes conversations and their side panels easier to navigate.

- **Features**

  - Post text messages while an agent answers and follow their delivery in the conversation (#3492)
  - See the files sent with each message, with unsent attachments kept in their conversation draft (#3490, #3502)
  - Explore team analytics, costs in euros and activity trends, then export them to Excel (#3310)

- **Improvements**

  - Navigate conversations with a collapsible sidebar, clearer panels and improved keyboard focus (#3485, #3486)
  - Keep the team wiki tree open where you left it and manage page titles and parents while editing (#3491)
  - Prepare presentation templates in the background and retry a failed preparation without uploading again (#3482)
  - Discover available chat models through authenticated Azure gateways (#3254)
  - Read spreadsheet dates more reliably and get clearer explanations when a table query fails (#3458)

- **Bug Fixes**

  - Find five suggested agents on the home page even when activity history is unavailable (#3510)
  - Follow document references consistently when searching, reading and summarizing (#3477)
  - Save generated documents containing stray null characters and download documents with international titles (#3477, #3468)
  - Open generated HTML results from their preview without misleading download links (#3512)

- **Deployment note**

  This upgrade requires a coordinated service rollout and database migrations. Follow the operator guide for pending messages, presentation templates, permissions and custom integrations before deploying.

**v3.10.0** - 2026-11-04

- **Summary**

  Create presentations from your instructions using a corporate template. Keep working while agents answer, send follow-up instructions during a response, and bring email files into your libraries. Personal settings are saved across visits, and new conversations receive clear titles automatically.

- **Features**

  - Build presentations from instructions with your own template or a shared platform template, preview them and download the result (#2679)
  - Queue follow-up messages or send instructions to an agent while it is answering (#3284)
  - Upload Outlook and email files to libraries or attach them to conversations (#3306)
  - Keep your language, theme and display preferences across visits (#3282)
  - Give new conversations a short automatic title, with an administrator-selected model (#3346)
  - Discover available chat models from compatible gateways and manage their defaults (#3230)
  - Use packaged skills for guided tasks, with platform-wide enablement controls (#3299)

- **Improvements**

  - Read speaker notes and chart values from PowerPoint attachments (#3318)
  - Preview diagrams using your current theme (#3252)
  - Find suggested team agents on the home page before your first conversation (#3340)
  - Run grouped administration self-tests with broader platform coverage (#3210)

- **Security**

  - Require team membership before listing a team's conversations (#3209)
  - Isolate document previews from the rest of the application (#3200)

- **Bug Fixes**

  - Keep approval answers after retryable errors and clearly distinguish pending, answered and expired requests (#2337)
  - Answers keep running during in-app navigation, with completion and input requests announced on every page (#2603, #3427, #3428)
  - Find documents in their current folders and honor disabled search visibility on supported stores (#3199, #3202, #3203)
  - Read structured table results reliably and show their query details (#3325, #3365)
  - Show a single card for each document or result in a message (#3353)
  - Reject invalid Word uploads clearly and use your name as the author of exported documents (#3338, #3421)

- **Deployment note**

  Apply database migrations and follow the coordinated service rollout in the operator guide. Review skill defaults and custom email processor lists; pgvector deployments must reapply previously disabled search visibility. Model discovery is optional.

**v3.9.2** - 2026-10-23

- **Summary**

  This security update fixes vulnerabilities in PDF reading, network communication and the display of formatted content.

- **Security**

  - PDF reading is updated to fix vulnerabilities (#3268)
  - Network communication components are updated to fix a critical vulnerability (#3268)
  - Formatted content and diagrams are cleaned with an updated library before they are displayed (#3269)

- **Deployment note**

  No configuration or data change: deploy normally, no additional action is needed.

**v3.9.1** - 2026-10-23

- **Summary**

  This security update fixes critical vulnerabilities in image handling. The chat trace is easier to read, with clear, translated labels for tool actions and agent questions.

- **Improvements**

  - Tool actions in the chat trace have clear, translated labels (#3261)
  - The empty chat screen no longer shows a background gradient around the message box (#3250)

- **Security**

  - Image handling is updated to fix critical vulnerabilities (#3243)

- **Bug Fixes**

  - Agent questions to the user appear in your language in the chat trace (#3257)

- **Deployment note**

  No configuration or data change: deploy normally, no additional action is needed.

**v3.9.0** - 2026-10-22

- **Summary**

  Administrators can delegate Platform Access management, and hosted applications can exchange files with their services. Chat and administration screens behave more reliably while commands or Free links are in use and after future updates.

- **Features**

  - Delegate Platform Access management without granting full platform administrator rights (#3235)
  - Upload and download files in compatible hosted applications (#3195)

- **Bug Fixes**

  - Chat tabs opened after this release recover if a later update makes part of the page unavailable (#3193)
  - The slash-command menu stays open while typing a command (#3221)
  - Free link history stays visible and joiner activity can be refreshed on demand (#3227)

- **Deployment note**

  If your authorization model is pinned, publish and pin the new model before deploying. Move existing application or Knowledge Base registrations to the new chart values, and review log rules for exception messages. See the operator guide for details.

**v3.8.0** - 2026-10-20

- **Summary**

  Platform administrators can create and edit teams from the administration page, and every team now has a description. Agents find documents and spreadsheets more reliably in large libraries. Agent pod installations can use a Gateway API route supplied by their Helm chart.

- **Features**

  - Create and edit teams, descriptions, and team administrators from platform administration (#3067, #3145)

- **Improvements**

  - Install agent and Knowledge Base pods through a parent Helm chart (#3182)
  - Configure an agent pod's Gateway API route through its Helm chart (#3187)

- **Bug Fixes**

  - Agents find and read documents and spreadsheets reliably in large libraries, with recovery from incorrect document references (#2845)
  - Complete the initial platform access import without a request error (#3176)

- **Deployment note**

  Apply the control-plane database migration before upgrading services. Deployments with a pinned authorization model must publish the updated model first. Gateway route activation is optional; existing documents need no re-ingestion.

**v3.7.1** - 2026-10-19

- **Summary**

  Mistral agents complete complex tasks more reliably, including presentation creation. Fred's installation images include refreshed system components.

- **Security**

  - Refresh system components in Fred's installation images with Ubuntu LTS security updates (#3167)

- **Bug Fixes**

  - Mistral agents run their tools instead of displaying technical instructions in long conversations (#3110)

- **Deployment note**

  Standard deployments need no additional action. Custom images based on Fred images require a package compatibility check; see the operator guide.

**v3.7.0** - 2026-10-18

- **Summary**

  Agents can find spreadsheets in both your conversation attachments and team documents. Administrators can refresh platform access without losing recorded removals. Standard installations include fewer optional dependencies while retaining PDF and presentation processing.

- **Features**

  - Refresh platform access from your directory, with a choice to preserve recorded removals or include people again (#3140)
  - Request local Keycloak login with a dedicated entry link when your organization allows it (#3133)

- **Improvements**

  - Discover and query spreadsheets from conversations and team documents while respecting the agent's selected document sources (#3007, #3151)

- **Security**

  - Refresh application dependencies and make Chroma and the optional PDF engine explicit installation choices (#3155, #3157, #3159)

- **Bug Fixes**

  - User searches with accented names work again on affected SQLite installations (#3086)

- **Deployment note**

  Apply the control-plane database migration before upgrading services. Review your storage and PDF processing choices, then deploy matching images and settings. Follow the operator guide; existing documents do not require re-ingestion.

**v3.6.1** - 2026-10-16

- **Summary**

  Fred itself is unchanged in this release. Its published installation package now explains how to deploy it.

- **Improvements**

  - The published Helm chart includes its installation guide, the Fred logo and links to the documentation (#3137)

- **Deployment note**

  No action needed: normal deployment is enough.

**v3.6.0** - 2026-10-15

- **Summary**

  Team administrators can invite people who already have platform access with one link. Platform administrators can find accounts in their configured directory, and document searches now respect current access. Operators can control which Knowledge Base services publish to Fred.

- **Features**

  - Share a team invitation link with people who already have platform access (#3116)

- **Improvements**

  - Find and whitelist people from your configured account directory, including Keycloak users who have not signed in to Fred (#3122)
  - Browse theme choices with aligned light and dark previews in platform settings (#3027)

- **Security**

  - Restrict Knowledge Base publication to services approved by your organization (#3104)
  - Search excludes documents outside the selected team or removed from a library (#3091)

- **Bug Fixes**

  - Folders show their complete document lists and preserve files linked elsewhere when deleted (#2845)
  - The Case sensitive switch is visible when editing platform access rules (#3117)
  - Team invitation pages no longer offer an unrelated contact-support action (#3119)

- **Deployment note**

  Operators must review Free-team admission and database access before upgrading. Deployments with Knowledge Base pods must register their publishers. Follow the operator guide for the staged rollout; no document re-ingestion is needed.

**v3.5.0** - 2026-10-14

- **Summary**

  Discover and share agents, choose a model for each conversation, and use several saved prompts in one message. Administrators gain clearer access controls and a browsable history of update announcements.

- **Features**

  - Explore shared agents, like them, and import them into your team when publishing is enabled (#3044)
  - Choose a model for each conversation while teams control available models and reasoning defaults (#3029)
  - Find team, personal, and platform commands by section and use several prompts in one message (#3073)
  - Reopen announcements and browse the update history (#3080)
  - Choose additional branded themes supplied by your organization (#3027)

- **Improvements**

  - Manage access exceptions and invitation links in clearer screens without losing rules when filtering is off (#3061, #3085, #3086, #3087)
  - Use GPT-6 Astra with tools when your organization enables it (#3097)

- **Bug Fixes**

  - Agents keep their answer when a tool fails, including in compatible chat integrations (#2588, #3003)
  - CSV and Excel questions with missing date cells return results instead of failing (#3059)
  - Plain-text and Markdown files with Windows-1252 characters or byte-order marks open correctly (#3004)
  - HTML artifacts download as PNG or PDF in Chrome and Edge (#3102)
  - PowerPoint template setup catches files without fields and reports validation failures clearly (#3093, #3094)
  - Resource folders keep their document list visible while ingestion runs (#3106)

- **Deployment note**

  Follow the operator guide for database migrations and a staged deployment. Replace any file whitelist with Platform access rules before upgrading. Marketplace publishing, GPT-6 Astra and custom themes need separate activation; no document re-ingestion is required.

**v3.4.0** - 2026-10-12

- **Summary**

  Describe an agent to draft its setup, combine reusable skills in chat and let enabled agents research the web. Administrators can manage platform access and publish release announcements.

- **Features**

  - Draft an agent's name, description and instructions from a plain-language request (#3009)
  - Combine shared skills and saved prompts in chat, with instructions available to preview (#2711)
  - Search the web and read public pages with agents when web research is enabled (#2980)
  - Manage platform access rules, user and team exceptions, and team invitation links (#2965)
  - Publish release announcements that users can reopen from What's new (#3016)
  - Recall sent messages with the arrow keys to edit and send them again (#3038)

- **Improvements**

  - Inspect document details directly from an agent's folder listing (#3052)
  - Configure the capabilities included with Graph agents from the agent form (#3049)
  - Agent questions and tool approvals have clearer choices and keyboard shortcuts (#3034)
  - Agent names stay distinct within each team or personal space (#3042)
  - Fill PowerPoint templates using either single or double braces around placeholders (#3020)

- **Bug Fixes**

  - Read saved conversations after deleting their agent (#2992)
  - Document uploads renew an expiring sign-in token instead of failing immediately (#3019)
  - Opening an in-app page in a new tab preserves the destination and sign-in session (#3000)
  - Document searches consider every selected file on affected deployments (#3002)
  - Agent searches respect the libraries assigned to the agent (#3049)
  - Agents can pause for free-text answers without failing the conversation (#3035)
  - The Help Center shows your configured contact-support link throughout its pages (#3018)

- **Deployment note**

  Follow the operator guide for the permission model, database migrations and staged worker and application upgrade. Access filtering will be activated later; web research, skills and autoscaling also need separate activation. No document re-ingestion is required.

**v3.3.0** — 2026-10-08

- **Summary**

  Choose whether an agent uses conversation attachments, team documents or both. Document-only answers include the enabled sources, and the agent setup form is easier to navigate.

- **Features**

  - Choose attachments, team documents or both for document-based answers (#2999)

- **Improvements**

  - Resources now focuses on document libraries; legacy personal, shared and agent file areas are retired (#2984)

- **Bug Fixes**

  - Reduced pauses while agents run tools or browse cloud folders (#2988)

- **Deployment note**

  Before upgrading, export needed files from retired areas, update custom integrations and remove retired settings. Follow the operator guide for the coordinated deployment. No document re-ingestion is required.

**v3.2.0** - 2026-10-06

- **Summary**

  Copy agents between teams, keep favorite prompts close at hand and personalize Fred with new themes and a profile picture. Interrupted Graph conversations can now continue where they stopped.
  Also added profile picture support for users.

- **Features**

  - Copy an agent to another team or your personal space (#2949)
  - Star prompts and find them with the Favorites filter (#2901)
  - Set, replace or remove your profile picture (#2977)
  - Choose Cobalt or Cloud themes, with a platform default set by your administrator (#2915, #2933)
  - Continue unfinished Graph conversations or choose to restart them (#2892)
  - Query all sheets of an Excel file attached to a conversation (#2837)
  - Sign in through your organization's configured identity provider (#2862)
  - Publish updated terms using a configurable version identifier (#2972)

- **Improvements**

  - Navigate with a compact sidebar and denser agent, prompt and resource pages (#2915)
  - Keep your chosen agent sort when returning to the page (#2959)
  - Follow large document imports without leaving progress stuck (#2940)

- **Security**

  - Updated dependencies reduce reported vulnerabilities in Fred images and the interface (#2934, #2956)

- **Bug Fixes**

  - A custom answer takes precedence over a selected choice in agent questions (#2924)
  - Documents containing literal comparisons open correctly in the rich-text editor (#2979)
  - Agent lists update after an administrator enables or disables a capability (#2950)
  - Revoking a person's sole elevated team role keeps them as a member (#2925)
  - Marketplace cards show nominated team administrators before charter acceptance (#2968)

- **Deployment note**

  Follow the operator guide for a coordinated database upgrade and configuration cleanup. Built-in evaluations move to the external application; verify its permissions before rollout. No document re-ingestion is required.

**v3.1.1** - 2026-10-02

- **Summary**

  You can answer several agent questions together and see your tool approval decisions in the conversation. Paused exchanges resume more reliably.

- **Bug Fixes**

  - Answer several agent questions together, including a custom answer, without losing progress (#2899)
  - Tool approval decisions appear immediately in chat and remain visible after reload (#2916)

**v3.1.0** - 2026-10-01

- **Summary**

  Imports now ask before replacing documents and stay visible until each file is ready. Agents can ask questions in chat, and former hidden document versions appear under distinct names.

- **Features**

  - Choose whether to replace a same-named document during import (#2876)
  - Track each import through completion in a side panel, including failures and interruptions (#2876)
  - Answer questions an agent asks during a conversation (#2840)
  - Approve a tool for the rest of a conversation (#2840)
  - Start a new chat with the same agent from the current conversation (#2875)

- **Improvements**

  - Former hidden document versions appear as individually named files (#2881)
  - Team avatars load faster and reuse the browser cache (#2842)
  - Other requests stay responsive while large uploads are stored (#2846)
  - Pagination takes less space in tables (#2898)

- **Security**

  - Tabular queries can no longer read external files or runtime settings (#2872)
  - Agent conversations reject unsafe runtime addresses (#2872)
  - Updated dependencies resolve reported security alerts (#2856)

- **Bug Fixes**

  - Empty or unreadable uploads explain what went wrong (#2841)
  - Marketplace prompt imports list only teams where you can add them (#2827)
  - Mistral agents run tool calls returned alongside text instead of exposing their syntax (#2848)
  - Deep agents show their task lists again (#2864)
  - Dropping a file on a folder no longer leaves the page overlay visible (#2888)

- **Deployment note**

  Check custom migration Job inputs and runtime paths before upgrading. The database upgrade gives former hidden document versions distinct names; this rename cannot be undone. No document re-ingestion is required.

**v3.0.1** — 2026-09-29

- **Summary**

  Run your team's saved prompts directly from chat by typing `/`. Conversations
  show the command used, with the full text available whenever you need it.

- **Features**

  - Give a team prompt a command and launch it from chat, adding your own instructions if needed (#2828, #2834)

- **Bug Fixes**

  - Importing a prompt shows its original team as already selected (#2828, #2834)

- **Deployment note**

  Apply the additive database migration during deployment. Existing prompts
  remain unchanged; no configuration change or content re-ingestion is needed.

**v3.0.0** — 2026-09-29

- **Summary**

  Platform admins can now publish announcements to every user, and failed
  documents can be relaunched straight from Resources. Graph agents run on the
  same engine as other agents, so approvals behave the same everywhere.

- **Features**

  - Platform admins write announcements, in French and English, shown as dismissible banners at the top of the app (#2805, #2807)
  - Raw or failed documents can be relaunched from Resources, one by one or in bulk, with progress tracked and no duplicate ingestion (#2783, #2784)
  - Agents understand an Excel workbook in one step: its sheets, column types, category values and number ranges (#2791, #2806, #2819, #2821)
  - Agents can optionally act strictly with the permissions of the person who started them; off by default (#2808, #2831)

- **Improvements**

  - Graph, ReAct and Deep agents share the same tool approvals, permissions and trace (#2816)
  - Mistral Medium can be used as a reasoning model (#2818, #2820)

- **Security**

  - The OpenAI-compatible chat endpoint rejects access to another user's conversation, even within the same team (#2810)

- **Bug Fixes**

  - Dialogs taller than the screen keep their action buttons within reach (#2807)
  - A refused tool call keeps its status after reloading the conversation (#2816)
  - The team administrator charter no longer appears when it is disabled (#2824)

- **Deployment note**

  Major release: follow the operator migration guide. Paused Graph agent runs
  cannot resume after the upgrade, and custom Graph agents using parallel
  branches must be adapted. Configured info banners are removed: recreate them
  as announcements. Ingestion must be drained before the database migration.

**v2.2.3** — 2026-09-25

- **Summary**

  Deep agents can now share files across turns and delegated tasks, combine their
  work, and open finished Markdown in an editable document. Mistral tool use and
  scrolling on pages with tall tables are more reliable.

- **Features**

  - Deep agents and their delegated tasks share conversation files across turns and runtime replicas (#2775)
  - Deep agents can combine text or CSV files into one output without copying their contents into chat (#2796)
  - Deep agents can open a workspace Markdown file in the document editor when both document capabilities are enabled (#2804)

- **Improvements**

  - A new runtime dashboard shows model and tool latency, tool failures and recovered Mistral calls (#2795)

- **Bug Fixes**

  - Mistral agents now execute valid tool calls returned as text instead of showing their call syntax in chat (#2746, #2795)
  - Tall tables now scroll within the page instead of pushing lower content out of reach (#2794)

- **Deployment note**

  Multi-replica agent deployments must configure a private shared object store;
  the chart now rejects local storage with multiple replicas. Existing Deep
  conversations with files stored in checkpoints may need to be restarted,
  because those files are not migrated. Deployments already using a
  `fred-runtime-conversations` bucket must set that bucket name explicitly.
  Single-replica deployments retain the local storage default.

**v2.2.2** — 2026-09-24

- **Summary**

  Deep agents now show their live task list above the chat, and the sub-tasks
  they delegate follow the same instructions, approvals and retries as the agent
  itself. Document ingestion keeps heavy files from holding up light ones, and
  the trace now explains what tabular and SQL steps actually did.

- **Features**

  - Deep agents show their evolving task list in a collapsible panel above the chat composer (#2724)
  - The team resources table can be sorted by name, date added or size, across every page of a folder (#2786)
  - A PPT Filler agent's saved template can be downloaded back from its options (#2779)
  - Knowledge Bases ingest through the same pipeline as uploads, with a fast, medium or rich profile per document (#2767)
  - Hosted applications follow Fred's light/dark theme and language live, and can offer file downloads (#2712, #2727)

- **Improvements**

  - Fast, medium and rich extraction run on separate lanes, and a failed ingestion shows its cause and stage in Resources (#2762)
  - The trace shows readable views for tabular document lists, schemas and value searches (#2778)
  - Agents retry automatically when a model provider is rate-limiting instead of failing the turn (#2535)
  - The agent form hides capability packs the team is not allowed to use (#2785)
  - The "Document reading" pack is retired: both document-access packs now include verbatim reading and extraction (#2732)
  - Agent cards are more compact, guess a more fitting icon, and a suspension banner no longer stretches the card (#2763, #2787)
  - Agents are told how to recover when they use a filename instead of a dataset identifier (#2743)
  - Each admin catalog entry shows which pod provides it and its real version (#2699)
  - The Help Center content is corrected and consolidated (#2782)

- **Bug Fixes**

  - Sub-tasks delegated by Deep agents now receive the agent's instructions, capabilities and approval protections (#2739)
  - Deep agents no longer fail on Mistral models or replay invalid tool history (#2740, #2741)
  - Capability tool calls now always appear in the trace (#2742)
  - A failed SQL query shows the submitted SQL and the engine's error instead of "0 rows" (#2733)
  - Windows-1252 CSV files no longer stall ingestion for minutes on offline deployments (#2690)
  - Conversations removed with the home-page cleanup now also disappear from the sidebar (#2772)
  - The last conversations in the sidebar are reachable again instead of hiding under the profile tile (#2773)

- **Deployment note**

  Agent pods now require `app.runtime_id`: the Helm chart sets it, but agent
  configurations written by hand must add it or the pod will not start
  (`fred-core`, `fred-sdk` and `fred-runtime` move to 4.0.0 together). Knowledge
  Flow now deploys a common worker plus fast, medium and rich extraction workers;
  drain in-flight ingestions first and upgrade API, workers and chart together,
  or keep a single worker with all roles (compact mode). The chart now creates
  the `s3-credentials` secret from content-storage credentials. One migration
  drops the demo echo capability tables.

**v2.2.1** — 2026-09-16

- **Summary**

  Teams can now use a governed wiki and scheduled Knowledge Bases to build
  shared knowledge over time. Admins get default teams and responsibility
  checks, while everyday work improves with Office previews, a clearer prompt
  editor, richer chat panels and month-to-month analytics.

- **Features**

  - Teams can keep a shared wiki with pages, history, restore, human approval for agent edits and agent-readable team rules (#2576)
  - Teams can add scheduled Knowledge Bases that mirror source documents into their own read-only libraries (#2645)
  - Team admins must accept a responsibilities charter before their admin rights take effect (#2658)
  - Platform admins can assign default teams for every new user without relying on built-in identity-provider groups (#2649)
  - Deep agents now run through the Deep runtime with human approval support and the capabilities they selected (#2227)
  - The prompt editor highlights Markdown and XML, offers copy-to-clipboard, and protects platform-owned prompt blocks (#2578, #2608)
  - Chat side panels now share one launcher rail for attachments, prompt library, reasoning, debug data and capability viewers (#2558, #2675)
  - Word, ODT and PowerPoint documents can open in the native preview tab, converted to cached PDFs on demand (#2581)
  - Analytics can step day, week, month and custom periods backward and forward from a sticky header (#2670)
  - Deployments can apply a custom frontend theme archive at startup without rebuilding the Fred frontend image (#2521)
  - Fred frontend packages now have independent release archives, provenance checks and publishing records (#2630)

- **Improvements**

  - First-party application backends can authorize Fred team and application access through a fail-closed SDK (#2542)
  - The admin features and teams pages avoid per-team authorization and user lookups that made large deployments slow (#2631)
  - Bulk document uploads are grouped and concurrency-limited so large drops no longer overwhelm authorization checks (#2547)
  - Reopening a conversation waits for its history and restores only the side panel the user actually left open (#2647)
  - The full reasoning panel can show complete reasoning or hide restated passages while preserving new facts and code (#2672)
  - The Resources usage counters load only when their panel is opened, avoiding unnecessary corpus scans (#2621)
  - The in-app help center now matches the current product navigation, roles, formats and privacy wording (#2570)
  - The frontend UI package adds shared dialog, menu, select, tooltip and chip primitives for extension authors (#2697)

- **Security**

  - Provider tool errors are sanitized before they reach ReAct agent output (#2568)
  - Model profiles that share a provider model now keep separate capability identities, so teams enable the intended profile (#2629)
  - Routine dependency updates: micromatch, tmp (#2587)

- **Bug Fixes**

  - Agents are now explicitly told how to continue reading long documents page by page (#2514)
  - Removing documents from a nested Corpus folder no longer moves that folder back to the root (#2632)
  - Knowledge Base folders are separated from human-managed folders in Resources (#2687)
  - Knowledge Base navigation refreshes across browser sessions and keeps its last good state after a transient refresh error (#2685)
  - An unlabelled fenced code block now renders as a block instead of as inline text (#2613)
  - Excel ingestion no longer fails when a workbook contains a chart that cannot be read (#2591)
  - The team header now shows the deployment default avatar, matching cards and search results (#2636)
  - Gateway model rows in the admin console show their display name, not just the shared wire model name (#2629)
  - The HTML artifact preview opens correctly on first load in Chromium (#2652)
  - Firefox users can scroll to the end of the GCU and accept it (#2655)

- **Deployment note**

  Additive migrations create the wiki, Knowledge Base, default-team and team-admin
  charter tables, and remove the retired shared task tables. Knowledge Bases,
  frontend theming and independent frontend packages are opt-in; existing
  deployments can upgrade without enabling them immediately.

**v2.2.0** — 2026-09-04

- **Summary**

  Attach a CSV to a conversation and the agent queries it as real data, with
  exact SQL, instead of reading a truncated preview. Teams can be granted hosted
  applications, shipped as their own container images and shown inside Fred. And
  admins gain a platform-wide prompt that opens the instructions of every agent.

- **Features**

  - A CSV attached to the chat becomes a dataset the agent queries in SQL, scoped to your conversation, instead of a truncated text preview (#2420)
  - Teams can be granted hosted applications - built and deployed as their own container images, shown inside Fred, with no rebuild of Fred to ship one (#2491)
  - Admins can set a platform-wide prompt that opens the instructions of every agent on the platform (#2455, #2412)
  - Paste a screenshot or a file into the chat composer to attach it to the conversation (#2515)
  - A team admin can rename their own team (#2516)

- **Improvements**

  - The team agents list has a search field and can be ordered by name, newest, or last updated (#2538)
  - The top-agents chart labels each series with the team the agent belongs to, so same-named agents no longer read alike (#2507)
  - Picking a folder in the document picker shows its files as selected, and one can be unticked to scope a turn to the rest (#2510)
  - Agents carry a smaller system prompt, leaving more room for the conversation (#2455, #2412)
  - An invite-only team in the marketplace shows its state instead of a button mailing its admins (#2537)

- **Security**

  - A non-member could list and read any public team's shared files, through the file browser and through an agent's filesystem tools; that now requires real membership (#2113)
  - Routine dependency updates: js-yaml, browserslist, fast-uri, @humanfs/node (frontend) (#2488, #2503, #2505)

- **Bug Fixes**

  - Asking an agent to fill a slide deck returned the deck with no preview, and PPTX slides were missing their images after ingestion (#2546)
  - Ticking one document in the composer picker still let the agent list and read the whole corpus (#2510)
  - An agent could not read a file attached to the conversation, though it could summarize and extract from that same file (#2495)
  - A conversation could fail to pick back up once an agent had used a tool (#2504)
  - The Sources panel listed entries with no readable content after a document-similarity search (#2504)
  - The agent form said a template offered no capabilities when the team had simply not been granted any (#2504)
  - A personal space showed a generic tile instead of your avatar in the side panel header (#2486)

- **Deployment note**

  The platform prompt adds one control-plane migration, applied on startup. The
  public-team file fix is computed from existing memberships - nothing to write.
  Hosted applications are opt-in: one must be registered in the control plane and
  in the frontend gateway before a team can be granted it. A CSV attachment is
  queryable only by an agent that has the tabular tools enabled. The fred-agents
  image now ships LibreOffice, required by the slide-deck preview.

**v2.1.39** — 2026-09-01

- **Summary**

  Agents can now build a web page and show it live beside the chat, saved as
  HTML, PDF or PNG. A new ops agent answers questions about the platform's own
  database in read-only SQL, and agents can find passages similar to a document
  you point them at.

- **Features**

  - Agents can produce a web page (HTML/CSS) rendered live in a sandboxed viewer beside the chat, with zoom, fit-to-width, copy and download as HTML, PDF or PNG (#2478)
  - A new "Platform ops" agent template answers questions about the platform database with read-only SQL, grounded on the real schema (#2458)
  - Agents can find passages across the corpus similar to a document you name, for targeted document-to-document comparison (#2461)

- **Improvements**

  - Capability viewers now span the full page height and push the conversation aside instead of floating over it, with the launcher rail in its own column (#2485)
  - Home focuses the search field on load and shows real team avatars in its results (#2484)
  - An agent template can declare the capabilities and reasoning settings a new agent starts with, so enrolling one takes no extra clicks (#1974, #2473)
  - An agent template that needs other capabilities can be enabled in one click: the admin page grants the missing ones, then the template - for a team, for personal spaces, or platform-wide (#2470)
  - Conversation tiles in the side panel are spaced apart instead of touching edge to edge (#2461)

- **Bug Fixes**

  - Large Markdown tables came back shuffled and cut off, so agents answered row questions wrong; a document's table is now returned whole and in order (#1645)
  - Renaming a folder in Resources did nothing - the old name came straight back (#2483)
  - Downloading several files at once from Resources failed, or produced a zip where all but one file were empty (#2483)
  - An agent waiting on your confirmation failed to resume, with a conflict error (#2479)

- **Deployment note**

  Additive - no action needed. The new capabilities are admin-gated and stay off
  until enabled for a team; the platform ops agent reads the platform database
  read-only, through the pod's existing credentials.

**v2.1.38** — 2026-08-28

- **Summary**

  Capability side panels now follow the conversation you are in: a launcher
  appears only once there is something to open, and reloading a conversation
  brings its cards back. Asking an agent to correct an existing deck no longer
  crashes the preview.

- **Improvements**

  - Capability side panels offer a launcher only once they hold something to open, each with its own icon, and no longer carry a deck or a document over from a previous conversation (#2459)

- **Bug Fixes**

  - A conversation reloaded from history came back without its capability cards - a generated deck, a written document, a link, a map (#2462)
  - Asking an agent to correct an existing deck crashed the slide preview (#2468)
  - The home page greeted you with a raw account identifier instead of your first name (#2471)

**v2.1.37** — 2026-08-27

- **Summary**

  Home is now a dashboard: one search field over every agent, team and prompt
  you can reach, your recent agents, and your own usage. Teams can publish
  prompts to a community marketplace. New teams start private, and a public
  invite-only team can be asked for an invitation by mail.

- **Features**

  - Home opens on a tabbed dashboard: a search field over every agent, team and prompt you can reach, plus your recently used agents (#2436)
  - Your activity tab tracks your conversations, messages and agents used over 7, 30 or 90 days, with your token footprint and a one-click cleanup of idle conversations (#2436)
  - Teams can publish prompts to a community marketplace, where anyone can browse them, copy one, or import it into their own spaces (#2317)
  - A Platform roles admin page grants and revokes platform admin and observer rights, with a protected primary admin and an audit trail (#2405)
  - Analytics gains an Engagement section: conversations per user, conversation depth and agents per user, each with a median, a distribution and a trend (#2426)
  - Folders can be selected in Resources and deleted, downloaded or excluded from search in bulk, along with everything underneath them (#2446)
  - A public invite-only team can be asked for an invitation: its card opens a mail to the team admins, prefilled (#2453)

- **Improvements**

  - New teams are private by default and stay invisible outside their members until an admin publishes them (#2443)
  - The chat composer's reasoning menu now names the answering model and the effort level in two separate sections (#2450)
  - The two general-purpose assistants are renamed and described in plain language, and no longer need admin or ops capabilities to be enabled for a team (#2409, #2429)
  - Local Langfuse traces can capture prompts, answers and tool payloads, off by default (#2442)

- **Security**

  - Routine dependency updates: aiohttp, cryptography, pyasn1 (#2401)

- **Bug Fixes**

  - "Most talked-to agents" called its message counts conversations, under-counted busy agents and merged two agents sharing a name into one line (#2431)
  - A Mermaid diagram with malformed syntax showed a parse error instead of the diagram; common defects are now repaired before rendering (#2382)
  - Enabling a capability on an agent failed with a generic error when its team lacked a required one; the blocking dependency is now named up front (#2408)
  - Voice dictation never worked on air-gapped deployments; a small Whisper model now ships in the image (#2406)
  - Renaming a document in Resources kept showing the old name until a reload (#2407)
  - The agent form reopened the prompt library every time the prompt field was emptied (#2438)
  - A chat turn that failed to start reported "[object Object]" instead of the real error (#2449)
  - Conversation tiles in the side panel pushed the date to the far right, and the delete button shifted the tile on hover (#2448, #2402)
  - Two agents used in the same conversation could resume from each other's saved state (#2415)
  - Token badges charged each tool call the whole prompt; a message now shows what it actually added (#2403)
  - A knowledge-flow upgrade could wedge its migration job on a table the service had already created at startup (#2314)

- **Deployment note**

  Existing teams keep their current visibility - only teams created after the
  upgrade start private. Knowledge-flow now refuses to start until its
  migrations have run and the tables are present, so let the migration job finish first - the chart ships
  every migration job off by default, fred-agents included, so enable it in your
  values or run the upgrade yourself (#2456). Chart config maps and secrets are
  ordinary release resources again, so `helm uninstall` removes them (#2440).

**v2.1.36** — 2026-08-20

- **Summary**

  Platform admins can now set one default chat model for everyone, with
  per-agent overrides per team. Folder rows in Resources tell you what is
  happening underneath them — still ingesting, how many documents failed, or
  done. The chat composer finally names the model your question actually goes to.

- **Features**

  - Platform admins can set a single default chat model, and each team can
    override it per agent using only models every runtime offers (#2365, #2380)
  - Folder rows in Resources summarize their contents: still ingesting, how many
    documents failed underneath — hover to see which and copy the list — or done (#2384)
  - Deployments can show an announcement banner above every page, configured
    centrally and optionally hiding itself after a set delay (#2400, #2395)
  - Team role badges explain what each role grants on hover, and a Member badge
    shows the baseline everyone holds (#2383, #2386)

- **Improvements**

  - Reasoning in the chat composer is now two named modes, instead of a state
    that read as though the model itself were off (#2387, #2389)
  - Error detail panels can be reached with the mouse to select and copy their
    text, and no longer open past the edge of the screen (#2384)

- **Security**

  - Routine dependency update: sqlparse (Python) (#2390)

- **Bug Fixes**

  - The chat composer named the model an admin had enabled reasoning on rather
    than the one answering; it now names the routed model and warns when your
    team cannot use it (#2387, #2389)
  - The Activity page listed every task twice (#2170, #2376)
  - A workbook containing a single empty sheet failed to ingest entirely; empty
    sheets are now reported and the rest of the workbook imports (#2392, #2393)
  - Private teams no longer appear in the marketplace to people who are not
    members (#2398, #2399)
  - A team's model routing no longer reports "no models activated" when an
    unrelated runtime is unreachable (#2380)
  - An ingestion that failed before reaching a processing stage showed "Erreur"
    with an empty details panel; the real message now shows (#2384)

- **Deployment note**

  Upgrade the agent runtime pods together with the platform: while a pod still
  runs the previous release, team model-routing policies cannot be edited.
  Stored routing policies are migrated in place — operation- and purpose-scoped
  rules, which no deployment used, are dropped. The announcement banner is
  optional and renders nothing unless configured.

**v2.1.35** — 2026-08-13

- **Summary**

  Drop a folder of any shape into Resources, and an upload that would exceed
  your storage quota is now refused before a single file crosses the network.
  Excel CSV exports ingest on the first try, very large tool results no longer
  take a turn down, and models with reasoning in the Chat UI can carry a proper display name from the
  catalog.

- **Features**

  - Models can carry a display name from the catalog, so the chat shows
    "Claude Sonnet 4.6" with the reasoning effort right next to it instead of a name guessed from its id (#2354)

- **Improvements**

  - Uploads are checked against your storage quota before anything is sent: an
    over-quota batch is refused with the real figures, and the meter refreshes
    itself after every upload, delete or cancelled ingestion (#2360, #2363)
  - Dropping a folder into Resources caps nesting at 15 levels, whether the
    structure is dropped or built by hand (#2355, #2357)
  - The chat character counter now appears only when you go over the limit,
    instead of sitting under every draft (#2358, #2362)
  - Copying your own message now looks and behaves exactly like copying an
    assistant reply (#2359)

- **Bug Fixes**

  - Reasoning turned on in a new conversation no longer switches itself
    back off when you send the first question (#2369)
  - A CSV exported from Excel with quoted multi-line fields could fail to
    ingest; it now imports on the first try (#2366, #2368)
  - A large PDF no longer freezes or crashes the tab: pages load as you
    scroll, and very large files open behind a confirmation (#2273, #2278)
  - Adding a label to a document failed on PostgreSQL deployments, and
    renaming a document left the old name on its indexed content
  - A task's error message could run off the bottom of the screen with no
    way to scroll or copy it, and "Ignorer" did nothing on a chat
    attachment error (#2366, #2368)

- **Deployment note**

  Personal and per-team storage limits are now present in the shipped
  production configuration — deployments relying on it had no quota enforced
  at all and will start enforcing them, so review the values before
  upgrading. The new `model_display_name` catalog key is optional; a catalog
  without it renders as before.

**v2.1.34** — 2026-08-13

- **Summary**

  You can now pick a reasoning effort and model identity from a new chat
  selector, and chat messages have a maximum length with a live counter so
  you never lose a draft to a silent rejection. Resources gains full-page
  folder drag-and-drop that mirrors your folder structure as nested tags,
  and corpus images now get AI-written descriptions. Several ingestion,
  upload, and session-handling bugs are fixed, including stuck "processing"
  documents, incorrect delete-confirmation counts, and intermittent freezes
  during session token refresh.

- **Features**

  - New reasoning selector: choose model identity and toggle reasoning
    effort on/off, with improved chat selection and copy behavior (#2339)
  - Chat input now enforces a maximum message length, with a live character
    counter and your draft preserved if a submission is rejected (#2253)
  - Resources: drop a folder anywhere on the page to upload into the folder
    you're viewing, or at the root to create a new library — the folder
    structure is mirrored as nested tags (#2341)
  - Corpus documents: images are now described by AI when a vision model is
    configured, matching the existing chat-attachment behavior (#2311)
  - Admins can grant an agent a capability to search documents by label
    across the whole corpus, opt-in and separate from standard document
    access (#2329)

- **Improvements**

  - Prompt-cache token usage is now visible and billed at a reduced rate in
    cost estimates (#2312)
  - The assistant message copy button is now always visible, and copying a
    message keeps clean formatting instead of leaking background colors
    when pasted into email clients (#2336, #2342)
  - Navigation panel styling made consistent between the Home and
    Marketplace panels (#2316)

- **Bug Fixes**

  - Very large tool results (a generated document, a large search hit)
    could silently overflow the model's context; the turn now fails with a
    clear error instead of crashing (#2350, #2352)
  - Fixed attachment upload progress showing "1000%" and upload errors
    displaying as "[object Object]" (#2344, #2345)
  - Stopping an in-progress ingestion now fully erases the half-uploaded
    document instead of leaving it stuck; Delete is disabled with an
    explanation while ingestion is running, and finished documents show a
    brief "Terminé" success badge (#2315, #2322)
  - The delete-folder confirmation now always shows the correct number of
    documents about to be deleted, including from subfolders (#2315)
  - A document stuck showing "processing" after a backend timeout now
    correctly shows as failed (#2279, #2287)
  - A corpus folder with many small subfolders could appear completely
    empty even when it wasn't; fixed (#2329)
  - Fixed intermittent freezes and stalled turns caused by session-token
    refresh; signing out now immediately stops using cached credentials
    (#2125, #2309)

- **Deployment note**

  Database migrations for chat session history are now enforced at
  startup — a deployment that skipped its migration step will fail fast
  with a clear message instead of silently drifting out of sync.
  Already-migrated deployments need no action.

**v2.1.33** — 2026-08-09

- **Summary**

  Agents can now read documents verbatim or exhaustively extract information
  from them, with a confirmation step before the token-heavy extraction runs.
  Team images become square avatars with a built-in crop editor, the primary
  navigation is reworked around a new Home panel listing your teams, and
  admins can route a specific model to an individual agent instead of only
  the whole team. Several display bugs and a UI freeze are also fixed.

- **Features**

  - Agents can now read a document verbatim (e.g. quote a specific section)
    or exhaustively extract information across an entire document, gated
    behind a confirmation step since extraction is token-heavy (#2293)
  - Team images are now square avatars with an in-app crop-and-zoom editor,
    replacing the old wide banner (#2300, #2302)
  - Reworked primary navigation: a compact icon column for Home,
    Marketplace, Help Center and Admin, with a new Home panel listing your
    teams and your role in each (#2298, #2301)
  - Admins can now route a specific model to an individual agent on a team,
    not just the whole team (#2280)

- **Improvements**

  - A confirmation prompt left open when the page reloads can now be
    answered, instead of leaving the step stuck as "running" forever (#2293)
  - Cancelling a confirmation prompt now shows immediately instead of
    leaving the step hanging (#2293)
  - A crashed conversation turn now shows a clear error entry with a copy
    button, instead of only a passing toast (#2293)
  - Prompt templates no longer reject unrecognized `{tokens}` — they always
    rendered safely, so the check only ever blocked working prompts (#2283)
  - Large document imports embed faster by learning the right batch size
    instead of repeatedly retrying batches the provider rejects (#2285)

- **Bug Fixes**

  - Admin analytics: the vertical usage chart renders again, and KPI tiles
    no longer overlap the chart grid (#2291)
  - Long values (e.g. full email addresses) in tables like Team Members no
    longer run into the next column (#2286)
  - The admin Capabilities page no longer occasionally freezes the whole
    app (#2276)
  - The Resources table now always shows the real filename as the document
    name (#2306)
  - Toggling a capability in the admin catalog now correctly refreshes the
    "included capabilities" indicators on the agent edit form (#2306)
  - Model routing: new override rules failed to save with a generic error;
    save errors are now shown clearly and conflicting rules are rejected at
    save time instead of silently picking a winner (#2280, #2281)

- **Deployment note**

  Database migrations now ship correctly in all production images,
  including fred-agents, which previously carried a broken migration file.
  Additive fix — no action needed for existing deployments.

**v2.1.32** — 2026-08-07

- **Summary**

  Agent creation gets a simpler capabilities experience: a new Simple view
  groups related capabilities into one-switch "packs", with guided setup for
  the PowerPoint and team-resources packs. The chat composer adds
  quick-access option chips and moves the document/library picker into its
  own side panel. Team admins can now delete evaluations, and PDF imports
  and multi-tool agent answers get more reliable.

- **Features**

  - Agent creation: a new Simple/Advanced toggle in the Capabilities tab
    groups related capabilities into "packs", so enabling a coherent feature
    is one switch instead of picking individual capabilities one by one;
    each pack shows whether its capabilities are actually enabled for your
    team (#2220, #2250)
  - The PowerPoint capability pack now walks you through uploading and
    validating the required template before you can save the agent (#2270)
  - The team-resources capability pack offers a simple folder-only scoping
    tree, alongside the existing per-document scoping in Advanced view
    (#2270)
  - Chat composer: quick-access option chips (e.g. search scope) sit right
    in the composer, and the document/library picker now opens in its own
    side panel instead of a cramped popover (#2264, #2259, #2252)
  - Redesigned confirmation card for approval requests during a
    conversation (#2264, #2252)
  - Team admins can now delete an evaluation and all its runs, cases,
    metrics and events (#2248)

- **Improvements**

  - Team marketplace cards you're not a member of are no longer clickable,
    cards line up at equal height, and a search field was added (#2270)
  - Prompts and Agents page headers, and the agents grid, are now
    left-aligned instead of centered (#2270)
  - The prompt preview dialog is vertically centered and capped in height so
    it can no longer overflow the screen (#2270)

- **Bug Fixes**

  - PDF documents with malformed text encoding could fail to import
    entirely; the broken characters are now cleaned up so import succeeds
    (#2261, #2266)
  - When an agent ran several tool calls at once and only one failed, the
    whole answer used to be replaced by the raw error — you now still get
    the answer built from the calls that succeeded (#2244, #2260)
  - Agents no longer mistake a folder for a document when summarizing,
    which previously caused an error (#2244, #2260)
  - The reasoning capability hint in the agent form now clearly states it
    applies for the whole conversation once turned on, not per question
    (#2262, #2263)

**v2.1.31** — 2026-08-06

- **Summary**

  The Kea-to-Swift migration tooling gains a new repair action for documents
  that already have their content and search index in place but were still
  shown as unprocessed after migrating — it fixes just that mismatch without
  reprocessing anything, and leaves documents with a genuine error untouched.
  The migration page also shows real error messages instead of a generic
  object error.

- **Features**

  - Kea-to-Swift migration: a new "Repair only" action fixes documents that
    already have their content and search index but were still marked
    unprocessed after migration, without re-running any other step (#2234,
    #2254)
  - The repair action skips documents that are still failing or in progress,
    so it never clears a genuine processing error (#2234, #2254)

- **Bug Fixes**

  - The Kea-to-Swift migration page now shows the actual error message
    instead of a generic "[object Object]" error (#2234, #2254)

**v2.1.30** — 2026-08-05

- **Summary**

  Switching back to a conversation you already opened now renders instantly,
  and reopens just as fast after a page refresh. Fixes stop the document and
  prompt pickers from sliding under the chat top bar, re-anchor drop-down
  menus that drifted on Windows, and clarify the agents page when no agent
  capability is enabled.

- **Improvements**

  - Switching back to a previously opened conversation is now instant, and
    stays instant after a page refresh in the same tab (#2239, #2241)

- **Security**

  - Routine dependency updates: cryptography and aiohttp (Python), fast-uri
    (frontend) (#2225, #2231, #2243)

- **Bug Fixes**

  - The document and prompt pickers no longer slide under the chat top bar
    and get clipped when expanded (#2245, #2246)
  - Switching conversations while one is still loading can no longer briefly
    show the wrong conversation's messages (#2239, #2241)
  - Drop-down menus no longer appear detached from their button on Windows,
    where a visible scrollbar shifted them sideways (#2233, #2235)
  - The agents page now explains that no agent capability is enabled instead
    of showing a bare empty list (#2238, #2242)

**v2.1.29** — 2026-08-04

- **Bug Fixes**

  - You can now delete files you attached to a chat session — deletion was
    previously blocked for everyone, including the person who uploaded the
    file (#2223, #2224)
  - A failed attachment deletion now shows an error message instead of
    silently doing nothing (#2223, #2224)

**v2.1.28** — 2026-08-04

- **Summary**

  The chat page gets a broad refresh — a new top bar, composer, and message
  bubbles — plus visible token usage for each reasoning step and for the
  whole conversation. Document summarization now asks for confirmation
  before it runs. Several reliability fixes address tool-approval requests
  getting stuck, slow typing in long conversations, and a sluggish admin
  Features page.

- **Features**

  - Chat page redesign: a new top bar with the conversation title and agent
    name, a redesigned composer, and clearer confirmation dialogs (#2207,
    #2214, #2218)
  - The top bar now shows the conversation's total token usage, and each
    reasoning step shows the tokens it used (#2217, #2218)
  - Picking a prompt from the library now inserts its full text into your
    message instead of attaching it as a separate chip (#2207)
  - The composer's "+" menu is now two buttons: one for attachments and
    prompts, one for the agent's tool controls (#2207)
  - A copy button appears on your own messages (#2214)
  - Summarizing a document now asks for confirmation by default before it
    runs; administrators can turn this off per agent (#2177, #2179)

- **Improvements**

  - The chat message list no longer jumps to follow new text while the
    assistant is still responding — it only follows a new turn or your own
    scrolling (#2218)
  - Reasoning steps (chain of thought) have a cleaner, easier-to-scan design
    (#2218)
  - Broad visual refresh of the chat page and its menus to match the rest of
    the app (#2207, #2214)

- **Bug Fixes**

  - Typing in the message box no longer lags in long conversations (#2222)
  - The conversation's total token usage now adds up every model call in a
    turn, instead of only the last one (#2218)
  - Approving or rejecting a tool request could get stuck showing "in
    progress" forever, or fail outright — both are fixed, and duplicate
    approvals are now prevented (#2177, #2179, #2216)
  - Editing a prompt or an agent now updates it immediately everywhere it's
    used, instead of waiting up to a minute (#2207)
  - The admin Features (capabilities) page loads noticeably faster (#2181)

**v2.1.27** — 2026-08-03

- **Summary**

  The admin capabilities catalog is now called Features, and the agent form's
  capability tab has a fresh look with an explanatory info banner and
  reasoning built right in. The team members page gets a quicker search and a
  tidier menu. Several reliability fixes tighten routing policy validation,
  prompt promotion, and platform-wide reasoning control.

- **Features**

  - Admin → Capabilities is renamed to Features; the agent form's "Tools" tab
    is renamed to "Capabilities" to match the capability cards it already
    showed (#2201)
  - The agent form's Capabilities tab now shows an explanatory info banner for
    non-technical users, and per-agent reasoning now lives in that same tab
    instead of the General section (#2202, #2203)
  - Team members page: a smaller search field and a "more" menu that holds the
    "Leave team" action, instead of a full-width button (#2200)

- **Improvements**

  - Agent creation form: cleaner template picker, capability cards, and toggle
    switches (#2202)
  - Prompt library picker in the agent form reads more clearly, with a
    relabeled close action and a bordered "Team library" panel (#2203)
  - Data tables, starting with the team members list, can now use a more
    compact row height (#2200)

- **Bug Fixes**

  - Capability option labels in the agent form, such as document access and
    summarization, now translate to French instead of always showing English
    (#2203)
  - Turning platform-wide reasoning off now takes effect immediately for
    everyone, instead of staying on for the rest of an already-open session
    (#2193)
  - Promoting a prompt to another team now keeps its emoji and tags (#2195)
  - Saving a team's model routing policy no longer accepts a model that isn't
    actually available on every server, preventing routing failures that only
    showed up later (#2197)
  - Revoking a capability or model now correctly shows every agent it affects,
    including agents built directly from that capability, and no longer
    blocks admins from revoking a model during a temporary catalog outage
    (#2191)

**v2.1.26** — 2026-08-02

- **Summary**

  Fred now ships with an in-app Help Center: a searchable, wiki-style
  documentation space covering getting started, features, guides,
  troubleshooting, FAQ, and platform architecture, in French and English.

- **Features**

  - New Help Center, opened from the profile menu: browse documentation by
    section, search across every page, and copy a direct link to any article
    or paragraph (#2192)

**v2.1.25** — 2026-08-01

- **Summary**

  Team editors can now organize their own prompt categories, and the Resources
  page for team documents has been redesigned with sortable tables, bulk
  actions, rename and download. Agents can offer step-by-step reasoning that
  users switch on per question. Several reliability fixes prevent the app from
  freezing or silently losing data under load, including three more PDF
  ingestion memory leaks.

- **Breaking changes**

  - **Model reasoning is now off until an administrator turns it on.** Reasoning
    used to be switched on in a deployment's model configuration file and applied
    to everyone, invisibly, with a redeploy needed to change it. It is now a
    toggle on each model row in **Admin → Capabilities → Models**. On upgrade,
    every model starts with reasoning **off**, including any model that was
    reasoning before — a platform administrator must switch it back on. Without
    this step the symptom is "reasoning stopped working after the upgrade" with
    no visible cause (#2166)

- **Features**

  - Admin → Capabilities → Models: each model that can reason now carries a
    reasoning toggle, applying to every team at once, effective without a
    redeploy. Models that cannot reason show no toggle — reasoning is a property
    of the model, not something an administrator can grant. This is separate
    from enabling a model for a team: enabling a model does not enable its
    reasoning — but switching a model off does switch its reasoning off, so a
    model re-enabled later never comes back reasoning unnoticed (#2166)
  - Agents can now offer reasoning as a per-question choice. Turn **Reasoning**
    on in the **General** tab when creating or editing an agent — next to its
    name and description, not among its tools — and users get a **Reasoning**
    switch in the chat composer's **+** menu to enable it for a single question.
    It starts off on every question. The switch only appears when the model can
    actually reason and an administrator has enabled its reasoning, never as a
    control that silently does nothing (#2166)
  - Team editors can create, rename, and delete their own prompt categories.
    Every team starts with a ready-made set of categories and prompts instead of
    sharing one fixed platform-wide list (#2174)
  - Clicking a prompt now opens a read-only preview with a copy button, instead
    of jumping straight into editing; editing stays one click away via the
    pencil icon (#2174)
  - The team Resources page's Corpus tab has been redesigned: browse folders
    through a breadcrumb trail, sort and multi-select files, and see storage
    usage broken down by file type (#2128)
  - Multi-select in Resources: delete, exclude from search, or download several
    files at once — a single file downloads directly, several download as a zip
    (#2128, #2165)
  - Renaming a file or folder in Resources now really renames it everywhere,
    including the search index and the file preview, not just its display label
    (#1864)
  - Choosing a team's default or target model for routing is now a dropdown of
    the team's enabled models instead of free text (#2167)

- **Improvements**

  - Agents are now capped at 12 tool calls per question. A model that gets stuck
    repeating the same lookup now stops and answers with what it has, instead of
    looping. Normal questions use far fewer calls and are unaffected (#2166)
  - Agents are told explicitly not to repeat an identical tool call within a
    question, which measurably reduces wasted lookups and latency with reasoning
    models (#2166)
  - Pages that used to show plain "Loading…" text now show a spinner (Prompts,
    Team Agents, the admin capabilities matrix, the audit log)
  - Heavy or unbounded queries on the tabular data feature no longer stall the
    app for other users — they're now capped and time out gracefully instead of
    blocking everyone behind them (#2190)
  - The app no longer freezes indefinitely if the sign-in server stops
    responding during a token refresh — it now recovers and prompts to sign in
    again instead of hanging every subsequent request (#2185)

- **Security**

  - Document summarization is now a separate, admin-gated capability instead of
    being bundled automatically with document access — a team admin must turn
    it on before an agent can use it (#2180)
  - Team routing policy settings are now only visible to team admins, editors,
    and analysts, not every team member (#2167)
  - Closed a gap where a chat session's saved prompts could be resolved without
    confirming the request actually owns that session (#2185)

- **Bug Fixes**

  - Fixed a crash affecting every question sent to an agent with two or more
    tool-using capabilities selected at once (#2185)
  - Fixed the server silently starting up and serving conversations without
    saving anything when its database was unreachable — it now fails to start
    instead (#2185)
  - Fixed the admin Capabilities page freezing (no visible scrollbar,
    unresponsive) when toggling a switch, including a race where a fast
    double-click on the same switch could trigger it (#2185)
  - Uploading a file in an unsupported format used to fail silently with no
    error message; it now shows the actual error (#2185)
  - Fixed the bulk zip download in Resources failing silently with no error
    message when it couldn't complete (#2185)
  - Fixed a crash when renaming an existing folder in your personal or team
    space (#2185)
  - Fixed legacy Office file formats (.doc, .xls, .ppt, .odt and similar)
    showing a generic icon instead of their proper file-type icon in Resources
    (#2185)
  - Fixed switching between conversations occasionally showing the previous
    conversation's saved prompts for a moment (#2185)
  - Fixed a failed "new conversation" creation permanently blocking that
    conversation from sending a message again, with no visible error (#2185)
  - The agent's reasoning now survives a page reload. Reasoning blocks were
    displayed live but never saved, so reopening a conversation showed the tool
    steps with the reasoning missing — as if the agent had thought nothing. Past
    conversations are unaffected: reasoning is kept from now on, not
    reconstructed backwards (#2166)
  - Fixed the document picker in the message composer truncating long file
    names (#2185)
  - Fixed a memory leak where the ingestion pipeline rebuilt its cloud storage
    connection on every operation instead of reusing one, adding up over many
    documents (#2188)
  - Fixed a memory leak in image-described PDF ingestion and in embedding
    generation where their respective models were rebuilt per call instead of
    being reused (#2188)
  - Fixed a slow background memory leak affecting every service that emits
    usage metrics (KPIs), caused by how a metric field was validated internally
    — could very gradually grow a service's memory over long uptimes (#2188)

**v2.1.24** — 2026-07-31

- **Summary**

  Another PDF ingestion memory leak is fixed: documents processed with OCR no
  longer reload the OCR model from disk each time, which could grow worker
  memory over a large batch and crash the processing pod.

- **Bug Fixes**

  - Fixed a memory leak in PDF ingestion where the OCR model was rebuilt for every document instead of being reused, which could crash the processing worker after handling many documents (#2184)

**v2.1.23** — 2026-07-31

- **Summary**

  PDF ingestion is more reliable: a memory leak that could crash the processing
  worker after handling many documents is fixed, and PDF files using OCR or
  image description now process faster after the first one in a batch. Storage
  quota accounting for team libraries is fixed — deleting documents now
  correctly frees up quota instead of drifting upward over time, and uploads
  without a tag no longer bypass the quota check. Several small Resources page
  glitches are also fixed: an incorrect "excluded from search" indicator,
  tooltips clipped near the top of tables, and the uploader's name briefly
  flashing as a raw ID after upload.

- **Improvements**

  - PDF documents using OCR or image description now process faster after the first file in a batch, since the underlying models no longer reload for every document (#2173)

- **Bug Fixes**

  - Fixed the "excluded from search" indicator showing on documents that were still processing, and disappearing once they were actually excluded — it now reflects the real state (#2173)
  - Fixed tooltips near the top of a table (e.g. the preview icon on the first row) getting clipped instead of showing fully (#2173)
  - Fixed the uploader's name briefly showing as a raw ID right after uploading a document (#2173)
  - Fixed a memory leak in PDF ingestion that could crash the processing worker after handling many documents (#2173)
  - Fixed storage quota not being released when documents were deleted, which could eventually block valid uploads even with space available (#2149)
  - Fixed bulk-deleting a folder with many documents sometimes stopping partway through, and deleting a folder occasionally also matching a similarly-named one (e.g. deleting "Sales" also touching "Salesforce") (#2149)
  - Fixed uploads without a tag/folder bypassing storage quota checks (#2150)

- **Deployment note**

  - If a deployment's storage-quota counts may have drifted before this fix (e.g. uploads rejected as over-quota despite available space), the storage-usage recalculation script now runs correctly and can be used to fix them. No action is required otherwise — this release is additive only.

**v2.1.22** — 2026-07-30

- **Summary**

  The team Resources page is rebuilt: a tab switcher and a rich, sortable table
  replace the old always-expanded tree, with search, real rename (folders and
  documents), multi-select bulk actions, and file-type usage dashboard cards.
  A document rename now actually changes its file name everywhere, not just
  its display label. Signing in no longer hangs the whole app if Keycloak is
  briefly slow or unreachable.

- **Features**

  - Team Resources page rebuilt: tab switcher, a sortable/paginated table (name, size, date added, author), and search within a folder (#2168)
  - Rename folders and documents directly from the Resources table — a document rename changes its actual file name, not just its display title (#2168)
  - Select multiple rows in the Resources table for bulk delete, bulk download (zipped for 2+ files), and bulk exclude/include from search (#2168)
  - Usage dashboard cards (files by type, storage by type), toggleable from the page header (#2168)
  - The document preview drawer can switch between the original file and its extracted text ("Fichier"/"Raw") (#2168)

- **Improvements**

  - A folder's size in the Resources table now shows its real total storage size, including subfolders, instead of just a document count (#2168)
  - The Resources table shows who uploaded each document (#2168)
  - Signing in no longer hangs the entire app if Keycloak is slow or unreachable — a stalled session refresh now fails over cleanly instead of blocking every request (#2168)
  - Fixed a couple of screen-reader accessibility issues (duplicate/missing status announcements) on the Resources page (#2168)

- **Bug Fixes**

  - A spreadsheet or CSV file could be wrongly flagged "excluded from search" and offered a fix-it action that risked corrupting its indexing — that badge and action no longer appear for this file type (#2168)
  - Renaming a folder in Mon espace/Espace d'équipe/Agents could crash instead of completing (#2168)
  - Deleting the last row of a paginated table could leave the page stuck empty with an incorrect page count (#2168)
  - Some legacy Word/Excel/PowerPoint file types showed a generic icon instead of their correct type and color (#2168)

- **Deployment note**

  - The three additional resource spaces (Mon espace, Espace d'équipe, Agents) are built and tested but ship behind an off-by-default platform feature flag (`enableAllResourceSpaces`) — only "Corpus d'équipe" is visible until that flag is turned on. No other action needed — all changes are additive.

**v2.1.21** — 2026-07-30

- **Summary**

  A permission gap that let a non-member of a public team view its prompt
  library and run its agents is fixed — team content and execution now
  correctly require membership. Signing in and switching teams is noticeably
  faster on larger platforms. The evaluation runs page now supports search,
  sort, and pagination at scale, lets you export results as versioned JSON,
  and shows who started each run; its dashboard counts and pager no longer
  show stale or empty results once an evaluation has many runs.

- **Features**

  - Evaluation run results can be exported as versioned JSON — a single case or a full run report — for archiving or further analysis (#2162)
  - The evaluation runs table shows who started each run (#2162)

- **Improvements**

  - Evaluation and evaluation-runs lists support search, sorting, and pagination, so large evaluation histories stay fast and scannable (#2162)
  - Settings pages' Back button now returns to where you came from, instead of always going to Agents (#2162)
  - Signing in and loading team pages is noticeably faster on platforms with many teams, and team role changes made elsewhere show up promptly instead of waiting out a cache (#2160)

- **Bug Fixes**

  - Evaluation run dashboard counts (active/completed/cases/critical failures) could be wrong once an evaluation had more runs than fit on one page (#2162)
  - Deleting the last run on a runs page could leave the pager empty until the next reload (#2162)
  - The built-in self-test agent could fail to provision with a "template not found" error (#2164)

- **Security**

  - Fixed a permission gap where a non-member of a public team could read its prompt library and execute its agents just because the team was publicly discoverable — both now correctly require team membership (#2147)

- **Deployment note**

  - The evaluation-run KPI fix depends on the separately-deployed `fred-agent-evaluator` backend also being upgraded (its new runs-summary endpoint, merged in fred-agent/fred-agent-evaluator#46). No other action needed — all changes are additive.

**v2.1.20** — 2026-07-29

- **Summary**

  Team pages load dramatically faster for platforms with many teams — what
  could take several seconds now loads in a fraction of that time. The team
  usage/activity page no longer fails to load document counts when viewed in
  team context, and a rare timing issue that could leave a just-hidden team
  briefly visible to everyone is fixed.

- **Improvements**

  - Pages listing teams (team switcher, team directory) load much faster on platforms with many teams (#2145)

- **Bug Fixes**

  - Team usage dashboard: document counts now load correctly instead of showing "Could not load activity" (#2145)

- **Security**

  - Fixed a timing issue where toggling a team from public to private in quick succession could leave it briefly visible to everyone instead of immediately private (#2145)

**v2.1.19** — 2026-07-28

- **Summary**

  Team resources now show the exact storage size used by each folder, and PDF
  documents can be toggled between their original view and the extracted
  markdown text. The Kea-to-Swift migration tooling also gains full agent
  coverage: every kea-created assistant, including the classic generic-tool
  agent, now migrates to its Swift equivalent, keeping any tool restriction it
  had instead of gaining full access to every tool.

- **Features**

  - Team resources: each folder now shows its exact total storage size (#2139)
  - PDF documents can be toggled between the original file view and the extracted markdown text (#2139)

- **Bug Fixes**

  - Kea-to-Swift migration: the classic generic-tool agent now migrates to its Swift assistant equivalent instead of being skipped (#2138)
  - Kea-to-Swift migration: a kea agent limited to a specific tool kept that limitation after migration, instead of gaining every tool available to the assistant by default (#2138)

**v2.1.18** — 2026-07-28

- **Summary**

  Further work on the Kea-to-Swift migration tooling: platform reset actions
  are consolidated onto the migration page, a rehearsal reset no longer
  leaves orphaned permissions behind, and the migration runbook adds a
  clearer data-handoff checklist.

**v2.1.17** — 2026-07-27

- **Summary**

  This intermediary release provides the necessary migration workflows to transform kea
  dumps into swift equivalent. This release is intermediary.

**v2.1.16** — 2026-07-27

- **Summary**

  Every role now gets a usage dashboard — team admins, editors, and analysts can see
  their team's token usage, storage, and activity, complete with an estimated carbon
  footprint and optional cost. Failed or cancelled tasks can be dismissed once for
  everyone, teams can now be made public or private and get a proper banner image, and
  adding several members at once is a single bulk action. The chat sidebar can group
  conversations by agent, and the agent creation form has been reorganized into a
  clearer four-tab layout. Several bugs around team roles, task dismissal, and
  document-library repair are also fixed.

- **Features**

  - Usage dashboards for every role: team admins, editors, and analysts see their team's token usage, storage, and activity; platform admins get a platform-wide view broken down by team (#2110)
  - Token usage everywhere now shows an estimated carbon footprint and energy use, plus an optional cost estimate (#2110)
  - Dismiss a failed or cancelled task once, and it stays dismissed for everyone who can see it — not just your own browser (#2110)
  - Admins can set a team's default AI model and override it for specific operations (#2118)
  - Teams can be set to public or private (private teams are hidden from the marketplace and closed to non-members), and joining is now a simple open/invite-only choice (#2121)
  - Team settings: upload a custom banner image and search the members table by name (#2121)
  - Add several team members at once with a bulk "Add members" dialog, assigning roles as you go (#2117)
  - Chat sidebar can group your conversations by agent; tiles now show the agent name and an absolute date/time (#2115)
  - A new admin page finds and repairs inconsistencies in the document library without deleting anything recoverable (#2112)
  - Agent creation/editing is reorganized into four tabs (General, Prompts, Tools, Engagement), with a new required "use case" statement (#2105)

- **Improvements**

  - Table pagination now shows a total page count and lets you jump straight to the first or last page (#2109)
  - Deleting a conversation or revoking a team member's role now asks for confirmation first, matching other destructive actions in the app
  - Search suggestion menus (e.g. adding a team member) now support full keyboard navigation

- **Bug Fixes**

  - Non-admin users could get a permission error viewing their own usage stats (#2110)
  - Personal spaces could incorrectly show the collaborative "team usage" sections meant for real teams (#2110)
  - Dashboard chart hover highlights were hard to see in dark mode (#2110)
  - A team's configured default AI model and routing rules were silently ignored when chatting — they now actually apply (#2118)
  - Dismissing a task could be sent to the wrong backend and silently fail; the activity view now combines tasks from every backend that runs them (#2110)
  - Adding a member with more than one role could silently keep only the highest one, and a role grant could fail without any error shown (#2117)
  - A conversation's "last active" time in the sidebar could get stuck instead of updating live (#2115)
  - Tooltips could stay open after clicking away from a button (#2115)
  - The document-library repair tool could delete documents that were still recoverable — it now only repairs, never deletes automatically (#2106)

- **Deployment note**

  This release includes several additive database migrations (task dismissal, team default-model routing, team visibility) applied automatically on upgrade — no action needed. If you plan to restrict which AI models a team can use, enable each model as default-on first in the admin Capabilities page: until you do, chats in that team will fail with no available model.

**v2.1.15** — 2026-07-24

- **Summary**

  Agent cards get a redesigned "more" menu with a new Duplicate action and a hover
  tooltip showing who created or last updated the agent. Team avatars now show an admin
  shield badge, and the team banner lists every role you hold on that team. The team
  banner also stays legible over any custom background image and is back to its full
  original size.

- **Features**

  - Agent cards: a top-right "more" menu now holds Edit and Deactivate, plus a new Duplicate action that clones an existing agent's setup into a new one, and Delete reachable directly from the card; a hover tooltip shows the agent's origin and who created or last updated it, and when (#2096, #2099)
  - Team avatars in the left rail show an admin shield badge when you're an admin of that team, and the team banner now lists every role you hold there (#2100, #2101)

- **Bug Fixes**

  - The team banner stays readable over any custom banner image, and is restored to its original taller size (#2097, #2098)

**v2.1.14** — 2026-07-24

- **Summary**

  The admin Capabilities page loads about twice as fast and shows team reach as clear
  badges instead of stacked text. A data-erasure request could get stuck forever if the
  agent behind one of its conversations had since been deleted — it now completes
  reliably. The message composer no longer clips your text after pasting, and no longer
  jumps you to the bottom while you edit earlier in a long draft. Closing side panels like
  "Manage teams" no longer strands keyboard focus.

- **Improvements**

  - The admin Capabilities page loads roughly twice as fast (#2089)
  - "Enabled teams" reach on the admin Capabilities page now shows as clear badges instead of stacked "3 team(s)" text (#2010)

- **Bug Fixes**

  - A data-erasure request could stay stuck forever if the agent behind one of its conversations had since been deleted — erasure now completes reliably (#2089)
  - The message composer no longer clips the top of your text after pasting, and no longer jumps you to the bottom while editing earlier in a long draft (#2010)
  - Closing a side panel (e.g. "Manage teams") no longer strands keyboard focus in a hidden area (#2089)

- **Deployment note**

  Adds a new nullable database column that tracks a session's originating runtime, applied via the standard migration step on upgrade — no manual action needed. Sessions created before the upgrade keep working via the previous lookup, unless the session's agent instance has already been deleted.

**v2.1.13** — 2026-07-24

- **Summary**

  Teams get flexible join rules (open, request-to-join, invite-only, or closed) with
  self-service join and leave; agent cards are redesigned with a dedicated Chat button and
  role display; you can now drag and drop whole folders onto the document library; and
  agents no longer surface a tool's raw internal error text as their final answer when a
  tool call fails.

- **Features**

  - Teams: choose how people join — open, request-to-join, invite-only, or closed — with instant self-service join for open teams, and any member can now leave a team on their own (#2084, #2086)
  - Redesigned agent cards: see an agent's origin and role at a glance, a dedicated Chat button, and an icon automatically guessed from its role (#2076, #2079)
  - Drag and drop files or whole folders straight onto a library folder to start uploading (#2078, #2080)
  - Admins can configure a custom warning banner on upload surfaces, with a one-time acknowledgment for chat attachments (#2077, #2081)

- **Improvements**

  - Asking an agent to "generate a PPT" or "write me a document" now reliably triggers the right capability in any phrasing, and PowerPoint generation grounds itself by searching your documents first (#2071, #2072)
  - "PPT Filler" is now called "PowerPoint generator" in the interface (#2072)
  - The chat's reasoning trace shows real SQL queries and document-search results with timing again, instead of a content-free "Done" (#2067)

- **Bug Fixes**

  - Agents no longer show a tool's raw internal error message as their final answer when a tool call fails — they retry or answer from what they already know instead (#2073)
  - Personal team spaces no longer appear in the team marketplace (#2069)
  - Fixed nested-folder drag-and-drop uploads failing outright (#2078)
  - Fixed a color conflict that could corrupt error-state colors across the app after opening the document editor
  - Fixed a crash that could occur closing a PDF viewer while a PowerPoint deck was regenerating
  - Fixed the new-agent template picker appearing off-center with only a few templates
  - Map locations in chat now show as a count summary instead of an interactive map, pending a replacement, due to a licensing issue with the previous map library

- **Deployment note**

  Additive only. The new team join-mode field is added via the standard migration step on upgrade — existing teams migrate automatically to request-only, preserving current behavior. The upload-warning banner is optional and stays off unless configured. No other operator action needed.

**v2.1.11** — 2026-07-22

- **Summary**

  Agents can now work directly with your document library: they browse the folders you
  have access to, summarize any document or chat attachment on demand, and use those
  summaries to search your corpus far more effectively. This release also adds two more
  capabilities: documents the agent and you write together in a live side pane (with
  Word/Markdown export), and PowerPoint templates filled straight from a conversation.

- **Features**

  - Writable Documents: the agent drafts a document in a side pane you can edit together — it sees your changes and revises in place, and you can export to Word or Markdown (#1905, #2027)
  - PPT Filler: give an agent your PowerPoint template and it fills the slides from the conversation and your documents, with an in-chat preview and a built-in authoring guide (#1903, #2020)
  - Agents can now browse your document library and summarize any document or chat attachment on demand, making corpus search far more effective (#1906, #2056)

- **Security**

  - Routine dependency updates: pyasn1 and setuptools (Python), fast-uri, immutable and svgo (frontend) (#2062, #2063)

- **Bug Fixes**

  - Clicking "Process" on a document now shows a live Processing status that flips to Ready/Failed on its own, instead of staying stale until a page reload (#2020)

- **Deployment note**

  Additive only — the new capabilities ship in the standard images and their database tables are created by the usual migration step on upgrade; the new `timeouts.summarize_read` knob is optional with a sensible default. Admins enable the new capabilities for their teams; no other operator action needed.

**v2.1.10** — 2026-07-22

- **Summary**

  Defense-in-depth authorization hardening for agent tool execution: every tool call in a
  ReAct turn is now individually re-authorized, and JWTs are rejected if their issued
  lifetime exceeds one hour, independent of what the issuing IdP was configured to allow.

- **Security**

  - Every tool call in a ReAct turn is now individually re-authorized against the caller's team (`CAN_READ`), not just once at turn start — a denied or stale team membership now blocks the specific tool call instead of being silently trusted for the rest of a long-running turn (`fred-runtime` 3.3.7)
  - JWTs are now rejected when their issued lifetime (`exp - iat`) exceeds one hour, regardless of what the issuing IdP was configured to grant — closes a gap where token lifetime was entirely delegated to IdP configuration with no application-side ceiling; Fred's own service-to-service tokens are short-lived and auto-refreshed, so this does not affect normal traffic (`fred-core` 3.4.7)

**v2.1.9** — 2026-07-21

- **Summary**

  Bug-fix release: ReBAC/authz gap closures (personal-team tuples, agent-kind
  capability id collisions, AuthorizationError 500s), evaluation-agent reachability
  fixes, and several UX/chart papercuts.

- **Bug Fixes**

  - Personal teams now get a real, self-healing ReBAC tuple — closes 500s/wrong 403s across filesystem, corpus, tags, tasks, evaluations (AUTHZ-08, #2038)
  - `AuthorizationError` now inherits from `PermissionError`, so a real ReBAC denial surfaces as 403 instead of an unhandled 500 (EVAL-03, #2042)
  - Reserve a namespaced id range for `kind="agent"` capabilities so they can no longer collide with `kind="tool"` ids (CTRLP-14, #2031)
  - Make the evaluation agent reachable from the frontend (#2037); forward the caller's bearer token to pod chat-controls evaluation, which was silently dropping all composer capability controls on auth-enabled deployments (#2030)
  - Tabular (CSV/XLSX) documents now reach "Ready" status instead of showing "Raw" forever (#2041)
  - Fix KPI preset endpoints 503ing due to an unhandled resilient KPI store wrapper (#2041)
  - Fix evaluation telemetry polling and conversation erasure edge cases (#2041)
  - UX pass: personal prompts no longer leak into team spaces, prompt categories trimmed to 7, library tree picker and capability-toggle fixes (#2032)
  - Fix Helm chart schema rejecting valid pod-level keys (`resources`, `imagePullSecrets`, `extraVolumes`, …) and migration hooks (#2025)
  - Fix worktree dev configs still binding a shared Prometheus metrics port (#2028)
  - Finish agent audit fields: `updated_by` column and creator/editor name resolution in the UI (#1952)

**v2.1.7** — 2026-07-20

- **Summary**

  Adds native Google Cloud Storage support for control-plane's team personalization assets (banner/logo images), and fixes GCS authentication on Trusted Partner Cloud / sovereign deployments such as S3NS.

- **Features**

  - Control-plane can now load team banner/logo assets from a native GCS bucket via Application Default Credentials / Workload Identity, in addition to the existing MinIO/S3-compatible and local filesystem backends (`content_storage.type: gcs`, control-plane-backend, fred-core, #2022)
  - New `signing_service_account_email` config knob for control-plane's GCS content store — mints short-lived V4 signed URLs via IAM `signBlob` (keyless) so team banners/logos remain viewable in the browser, extending the signing mechanism already used for knowledge-flow's internal tabular Parquet reads (`docs/swift/design/DESIGN.md` §3)

- **Bug Fixes**

  - Fix `UniverseMismatchError` ("The configured universe domain (googleapis.com) does not match the universe domain found in the credentials") on every native-GCS backend (control-plane's new content store, knowledge-flow's content store and file store, fred-core's virtual filesystem) when deployed on a Trusted Partner Cloud / sovereign GCP variant such as S3NS — the GCS client now derives its universe domain from the loaded ADC credentials instead of assuming the public `googleapis.com` default, so the same code works unmodified on public GCP and on S3NS (`fred-core` 3.4.6, `knowledge-flow-backend` 1.5.3, `control-plane-backend` 1.6.1)

- **Deployment note**

  No new required config for existing MinIO/local deployments — additive only. GCS deployments (including already-running knowledge-flow-on-S3NS instances) pick up the universe-domain fix automatically on upgrade, no config change needed. Control-plane's new `gcs` backend needs `storage.content_storage.signing_service_account_email` set (see `deploy/charts/fred/values-gcp.yaml`) — the signing service account needs `storage.objects.get` on the control-plane `-objects` bucket, and the Workload Identity service account needs `iam.serviceAccounts.signBlob` on it (may reuse the same signing account already configured for knowledge-flow's tabular reads).

**v2.1.6** — 2026-07-20

- **Summary**

  First release with production ready agent evaluation framework.

- **Features**

  - One-click "Rerun" on the evaluation runs list, reusing the most recent run's target — the daily re-run workflow is a single click instead of a target picker every time (falls back to "New run…" when there's nothing rerunnable yet)
  - New shared `Breadcrumb` navigation component (Evaluations list → one Evaluation's runs → one Run's cases), replacing the duplicate back-button pattern on each page

- **Improvements**

  - Evaluation run/case progress now polls the run data directly instead of depending on the shared task-activity SSE stream, which opens one long-lived connection per active task per browser tab and can exhaust the browser's shared per-origin connection limit across two open tabs
  - Run and case progress queries no longer poll out of lockstep: the cases table forces one final refresh exactly when a run reaches a terminal state, closing a race where the run showed "Done" while a case row stayed stuck on "Running"
  - The "Scores by metric" panel is now labelled as a partial, still-updating average while a run is live, instead of reading as the final score under the same "Global score" label
  - Evaluation creation now returns to the full evaluations list instead of jumping straight into the new evaluation's (empty) run list, keeping "starting a run" a deliberate next step
  - Evaluation empty states (list and per-evaluation runs) now use the same sober `ServiceNotice` component already used elsewhere for "no X available" messaging, instead of a large standalone icon with its own redundant call-to-action button
  - The evaluation run detail page's Langfuse action no longer renders as a permanently-disabled "offline" button when telemetry is enabled in config but was never actually reachable — only shown when a session is available or genuinely still pending
  - `GET /teams/{team_id}/candidate-members` (new, team-scoped): a team admin can now search for a user to add to their team without requiring platform-admin rights, which the existing org-wide `/users` listing required

- **Bug Fixes**

  - Fix the evaluation worker's service-account identity being denied on every run case (`prepare-execution` requires `CAN_USE_TEAM_AGENTS`, which the service-agent allowlist never carried) — every evaluation run was blocked from executing (fred-core 3.4.5)
  - Fix the evaluation worker's service-account identity being denied on `get_tabular_dataset_schema` — the same service-agent ReBAC bypass already used for document/tag access was never applied to tabular datasets, 403'ing every evaluation case touching a team's tabular corpus (`knowledge-flow-backend`, #2018)
  - Fix evaluation run rows never reaching a terminal state on a full workflow failure, and never showing incremental per-case progress while running — both left the runs list stuck at "Pending 0/N" (`fred-evaluation-backend`)
  - Fix a case-drawer table column overflow where a long judge-profile label could clip the Detail/Delete action buttons
  - Fix a team admin's "add member" search silently returning nothing (403 swallowed) because it called the platform-admin-only `/users` listing instead of a team-scoped endpoint

**v2.1.5** — 2026-07-20

- **Summary**

  Closes the remaining CAPAB-01 agent-template capability gating gaps (`depends_on`
  enforcement, suspend/revive symmetry, import-sweep idempotency), ships increment 1 of
  tabular dataset discovery via semantic search, and lands a native in-app PDF viewer
  alongside continued MUI-to-rework frontend migration. Includes a full independent
  4-lens code review pass with fixes for every blocking/should-fix finding, several of
  them deploy-relevant.

- **Features**

  - `depends_on` gate: enabling a `kind="agent"` capability for a team or personal space now rejects (409) when its default tool capabilities aren't yet usable, closing the live bug where an agent could be enabled with a still-disabled dependent tool (CTRLP-14, #2004, #2015)
  - Dataset pointer chunks (increment 1): tabular/SQL datasets are now discoverable by a generalist agent via semantic search, gated off by default pending a deliberate rollout decision (RUNTIME-10, #2014)
  - Native PDF rendering unified into a single `DocumentViewer`, shared by chat citations and the corpus workspace preview drawer — every PDF previously rendered as markdown-only text regardless of upload format (FRONT-13, #1956)
  - SQL agent grounds generated queries in real, sampled column values instead of guessing string casing/format, removing a silent wrong-case "no data found" failure mode
  - First deep-agent template exposed: `fred.github.deep_assistant` (blank-slate, plans before it acts, same enrollment model as the general assistant). No filesystem tool by default — operators add it explicitly once ready

- **Improvements**

  - Revoking a team's grant on an agent-template capability now suspends its dependent instances consistently, and re-granting it reliably revives them again — previously revival only matched tool-level selections, so a template-suspended instance could never come back (CAPAB-01, #2004)
  - Import capability sweeps stay correctly scoped and idempotent across retried/duplicate import jobs
  - Checkpoint erasure now reports a real deleted-row count instead of always `None`, matching its sibling history-erasure endpoint (fred-runtime 3.3.5)
  - ReAct thought events now carry a real `duration_ms` instead of always `None`
  - DeepAgent (the minimal multi-step planning runtime) now emits the same audit/KPI/log trail as every other agent, closing a gap that predated any Deep agent being exposed
  - Removed dead frontend code: the unused `monitoringApi` slice, the kubernetes/statistics endpoints and Helm flag, and five npm dependencies with zero import sites
  - Continued MUI → rework migration: `Protected` guard, `ConfirmationDialogProvider`, `PageError`/`PageUnauthorized`, `LibraryTreePlayground`, and `PdfStreamingDocumentViewer` ported off MUI
  - Removed the unused Weaviate vector-store backend (not selected by any checked-in config)
  - Routine dependency bump: langchain 1.3.10→1.3.14, langgraph 1.2.5→1.2.9, deepagents 0.6.10→0.6.12

- **Bug Fixes**

  - Fix in-memory and Chroma vector stores not upserting by `chunk_uid` — re-ingesting a dataset appended a duplicate pointer chunk or silently dropped the update instead of overwriting it
  - Fix dataset pointer chunks being invisible to search (never marked retrievable) and orphaned on deletion (never marked vectorized)
  - Exclude dataset-pointer and low-relevance chunks from the chat Sources panel — a discovery-pivot chunk or near-zero-relevance hit was previously cited as if it were the answer's real source
  - Fix checkpoint/history erasure crashing the whole erase-session fan-out on a non-JSON or empty 2xx response, instead of isolating the single store failure
  - Fix a `DocumentViewer` race where switching documents mid-fetch let a stale response overwrite the newer document's content and title
  - Revert a live-testing config leftover that had left dataset pointer chunks enabled by default in 7 checked-in config/Helm files, including the GCP values file — now correctly gated off pending a deliberate rollout decision

**v2.1.4** — 2026-07-19

- **Summary**

  Production observability and capability-admin consolidation release for the GKE validation campaign.
  This release narrows Fred’s runtime surface and clarifies the production observability target:
  Fred emits structured application/KPI logs and metrics, but no longer exposes its own raw log
  exploration UI, endpoint, or agent tool. Log exploration is delegated to OpenSearch Dashboards;
  KPIs/metrics are exposed for Prometheus scraping. The release also improves capability-admin
  health/impact visibility so platform administrators can see which agents are affected by
  capability availability changes before or after they happen.

- **Features**

  - Capability admin health now distinguishes healthy, suspended, and unknown/unreachable agent impact, with drill-downs for affected instances.
  - Capability default/team/personal-scope changes now report suspended/revived agent impact in the admin UI.
  - Production configs are consolidated around the current target deployment posture for Control Plane, Knowledge Flow, workers, and Fred Agents.

- **Security / Observability**

  - Generic application/KPI logs remain emitted and storable in OpenSearch, but security/audit events stay structurally separated from the generic application log store.
  - Generic log records now carry a closed structural category (`application` or `kpi`) derived from logger identity, never from message text.
  - KPI/log sink writes are resilient/fail-open so an unavailable observability backend does not break business requests.
  - Sensitive content confinement was hardened so prompts, responses, tool arguments, and document fragments are not written into KPI/log records.
  - OpenSearch Ops surfaces remain gated behind platform-observer authorization.

**v2.1.3** — 2026-07-16

- **Summary**

This release hardens the import swift contract in order to safely be used a first production release.

- **Improvement**

  - make the swift import production ready (#1993)

**v2.1.2** — 2026-07-16

- **Summary**

  Follow-up hardening on the v2.1.1 bootstrap/provisioning candidate. Closes the AUTHZ-07
  chart secret-boundary release gate and consolidates its remaining review notes into the
  canonical AUTHZ-07/OPS-04 backlogs. No application behavior change. (AUTHZ-07, #1991)

- **Security**

  - The Control Plane's Alembic migration Job no longer receives `FRED_BOOTSTRAP_TOKEN` (or any other app-only `extraEnvVars`) — scoped to the Deployment only, with CI now proving exactly one rendering location (AUTHZ-07, #1991)

**v2.1.1** — 2026-07-15

- **Summary**

  Root platform-admin bootstrap and declarative platform provisioning. A fresh Fred
  deployment now creates its first `platform_admin` through a one-time, secret-gated
  bootstrap page instead of a config-seeded subject list, and every subsequent
  platform/team role can be provisioned declaratively via a `users.json` import bundle.
  (AUTHZ-07, #1986, #1987)

- **Features**

  - Root platform-admin bootstrap: a one-time, deploy-secret-gated flow (env var or file, Kubernetes-Secret-safe) grants the very first `platform_admin`, replacing the removed config-seeded `platform_admin_subjects`/`platform_observer_subjects` path (AUTHZ-07, #1987)
  - Declarative platform provisioning: a `users.json` import bundle grants platform and cumulative team roles directly, reconciling roles on both new and pre-existing teams (AUTHZ-07, #1987)
  - Platform import outcomes are now visible in Activity — a partial "with warnings" import is distinguishable from full success, with per-phase granted/skipped/processed counters (AUTHZ-07, #1987)

- **Bug Fixes**

  - Fix `BootstrapGuard` trapping auth/ReBAC-disabled deployments (the default insecure/dev config) on a bootstrap form that could never succeed (AUTHZ-07, #1987)
  - Fail closed instead of silently succeeding when a `users.json` import runs with ReBAC disabled (AUTHZ-07, #1987)
  - Normalize the env-sourced bootstrap secret (strip trailing newline) so Kubernetes-Secret-backed tokens compare correctly (AUTHZ-07, #1987)

**v2.1.0** — 2026-07-13

- **Summary**

  Authorization milestone. Fred's authorization model is now fully self-owned: Keycloak
  authenticates identity only (login, JWT, stable `sub`), and every platform and team
  permission — `platform_admin`/`platform_observer`, `team_admin`/`team_editor`/`team_analyst`/
  `team_member` — is a stored OpenFGA relation, never derived from a Keycloak role or group.
  Team roles are now cumulative (one person can hold several roles on the same team at once),
  and teams are no longer backed by Keycloak groups at all — a team is purely an
  OpenFGA-governed registry entry. (AUTHZ-05, AUTHZ-06, #1957)

- **Features**

  - Keycloak is identity-only; Fred/OpenFGA owns all platform and team authorization, with no legacy role/group bridge remaining (AUTHZ-05, #1957)
  - Team roles are cumulative — a user may hold `team_admin`, `team_editor`, and `team_analyst` on the same team at once, each granted and revoked independently (AUTHZ-06, #1957)
  - Teams fully decoupled from Keycloak — team creation, membership, and role management are pure OpenFGA operations (AUTHZ-05, #1957)
  - Platform-admin-gated team registry governance: list every team, delete a team, rescue an orphaned team left with no admin (AUTHZ-05, #1957)

- **Security**

  - Closed a live escalation where any Keycloak `admin` role holder implicitly became `owner` of every team (AUTHZ-05, #1957)
  - Closed an organization-level content bypass that let any global `editor` role holder read or process any team's content (AUTHZ-05, #1957)

**v2.0.2** — 2026-07-06

- **Summary**

  RGPD-ready increment. Deleting a conversation now **provably erases it** — its
  history, checkpoints, and attachments are removed across every store, not just
  hidden. Teams get a **Data & Retention** setting to defer erasure by a chosen
  window (capped by the platform), and platform/team admins get an **erasure
  schedule** showing what is scheduled, in progress, and completed.

  Security remediation increment. Sweeps the open Dependabot and CodeQL alerts on
  the `swift` branch: vulnerable frontend and Python dependencies are upgraded,
  an unused developer tool is removed, CI token scope is tightened, and the
  published libraries are re-released with the patched dependency floors so
  downstream agent pods cannot resolve the vulnerable stack. (#1917)

- **Features**

  - Data & Retention team setting: choose how long deleted conversations are kept before full erasure, within the platform-allowed limit (CTRLP-12, #1914)
  - Erasure schedule view for platform and team admins — scheduled (with due date), in progress, completed; a wedged erasure is flagged as **stalled** instead of failing silently (CTRLP-12, #1914)
  - Governed evaluation runs on real conversations within the retention window (CTRLP-12, #1914)

- **Security**

  - Patch vulnerable frontend dependencies — `react-router`, `dompurify`, `vite`, `http-proxy-middleware`, `echarts` (5→6), `js-yaml`, `@babel/core` (#1917)
  - Bump **FastAPI 0.116.1 → 0.139.0** and **Starlette → 1.3.1** across all backends, with patched floors baked into the published lib bounds — `fred-core` 3.4.1, `fred-runtime` 3.3.1, `fred-sdk` 3.3.1 (#1917)
  - Remove the unused `developer_tools/ai_tools`, retiring its dependency alerts (#1917)
  - Set least-privilege `GITHUB_TOKEN` permissions on the migration-check workflow; triage and dismiss the remaining CodeQL findings as documented false positives (#1917)

- **Bug Fixes**

  - Deleting a conversation always converges: if the erase can't complete immediately, it is hidden right away and retried automatically until fully erased — never left half-deleted (CTRLP-12, #1914)
  - Retrying or double-clicking a scheduled deletion no longer creates duplicate entries in the erasure schedule (CTRLP-12, #1914)
  - Fix the team banner upload breaking the build after the generated API client was refreshed (#1917)

**v2.0.1** — 2026-06-28

- **Summary**

  Security milestone. As of this release, Fred's runtime security model is **final and
  solid**: each agent pod is the execution authority and authorizes every request itself —
  validating the Keycloak JWT and running a pod-side OpenFGA ReBAC check (audience and
  team-binding enforced). It introduces the opt-in `security.profile: c3` hardened posture
  (fail-closed: strict JWT issuer/audience validation, no no-security/mock-admin, ReBAC
  required). Alongside the security work it ships a native Google Cloud Storage content
  backend (Workload Identity), a new PDF extractor, evaluation-campaign support on the
  task/event-bus API, config-driven branding, and human-friendly chat tool-call traces.

- **Features**

  - Hardened runtime authorization model, now final: each agent pod authorizes every request via the Keycloak JWT + a pod-side OpenFGA ReBAC check, with audience and team-binding enforced (RUNTIME-07, #1862)
  - Opt-in `security.profile: c3` hardened posture — fail-closed strict JWT issuer/audience validation, no no-security/mock-admin, ReBAC required (RUNTIME-07, #1862)
  - Native Google Cloud Storage content backend via ADC / Workload Identity for the content store and virtual filesystem (#1805)
  - Evaluation-campaign support on the task and event-bus API (#1827)
  - Config-driven branding: frontend branding wired from `config_json` (#1842, #1851)
  - Scheduled live-stack validation of GKE releases via an admin self-test harness (VALID-02, #1837)

- **Improvements**

  - New PDF extractor for higher-fidelity ingestion (#1790)
  - Human-friendly tool-call labels in the chat trace (CHAT-12 / CHAT-14, #1816, #1824)
  - Durable agent runtime store on Postgres, replacing the ephemeral sqlite path (#1862)
  - Repeatable review protocol and audit signals; RFC/doc cleanup pass (#1841, #1849)
  - Remove dead frontend components and untrack the benchmark binary (#1856)
  - RFC for a deterministic Excel extraction pipeline (INGEST-02, #1845)
  - Flag AGPL dependency pending removal (#1846)

- **Bug Fixes**

  - Fix `values-local` mismatch with `schema.json` (config schema drift)
  - Fix full-width CSV markdown rendering in the attachments preview drawer
  - Fix Personal Team avatar shape hover styling
  - Use Mistral models for `configuration_worker.yaml`
  - Revert default knowledge-flow configuration to the public Mistral API
  - Fix typos in translation files

**v2.0.0** — 2026-06-24

- **Summary**

  Major release. This version establishes the **agentic pod** architecture: agents are
  now built and deployed as standalone services in their own repositories — the control
  plane discovers them, enrolls their agents, and routes execution to them, with no
  dependency on the Fred monorepo. It also ships an in-app KPI analytics dashboard, a
  substantially reworked chat UI (attachments, prompts, voice dictation, reasoning
  traces), a unified virtual filesystem with provenance, and a richer ingestion stack
  (audio/video transcription, faster PDF extraction). Helm packaging is hardened with
  generated config schemas and Gateway API support.

- **Features**

  - Agentic pod architecture — design and run agents as independent HTTP services in their own repository; the control plane is the sole authority for pod discovery and agent enrollment (see `docs/swift/SWIFT_ARCHITECTURE.md`)
  - KPI analytics dashboard — active users, conversations & messages, agents, resources (OBSERV-02, #1722)
  - Reworked chat UI: in-chat attachments and enhanced composer (#1712), wired-in prompt library (#1782), document picker and local MCP config (#1731)
  - Voice dictation in the managed chat composer (CHAT-11, #1769)
  - Model reasoning support with improved thought traces (#1770)
  - Unified virtual filesystem with bounded paginated reads and provenance (#1794, AGENT-FILESYSTEM)
  - AudioProcessor for audio/video transcription via faster-whisper (#1708)
  - Shared global base prompts for all default agents (#1696)
  - Mindmap agent and deeper mindmap rendering (FILES-02)

- **Improvements**

  - Switched the ingestion processor from pymupdf to pymupdf4llm for improved PDF-to-Markdown handling performance in Fast mode (#1626)
  - New medium and rich extractors for higher-fidelity ingestion (#1718)
  - Targeted similarity comparison search in knowledge-flow (#1778)
  - Helm: Gateway API HTTPRoute support (#1759), values.schema.json generated from backend config schemas (#1729), JSON-schema generation and CI validation (#1725)
  - Use control-plane auth settings for the frontend instead of config.json (#1750)
  - Reconcile abandoned tasks against Temporal and emit ingestion task events (OPS-04, #1763, #1776)

**v1.5.4** — 2026-05-11

- **Features**

  - Add markdown processor for chat attachments (#1593)
  - Expose metrics for prometheus scraping on control plane (#1592)
  - Add configurable upload warning alert to document upload drawer (#1597)

- **Bug Fixes**

  - Typo in link in mail to request to join a team (#1589)
  - Spurious langfuse error log (#1594)
  - Cannot read properties of undefined (reading 'toLowerCase') in TeamContentNavbar (#1609)

**v1.5.3** — 2026-05-03

- **Improvements**

  - Add capacity to specify custom RetryPolicy for Temporal activities (#1576)

- **Bug Fixes**

  - Fixed semantics versus hybrid default values (#1580)
  - Fixed runtime binding error in agentic when publishing KPIs (#1577)

**v1.5.2** — 2026-05-02

- **Features**

  - Streaming responses now enabled for all agent types — previously limited to v2 ReAct agents
  - Token usage metrics (`llm.tokens_input`, `llm.tokens_output`, `llm.tokens_total`) now emitted per streaming session for all agents

- **Bug Fixes**
  - Fix team identity not resolved in `_stream()`, causing KPI and conversation history to miss the personal team default

---

**v1.5.1** — 2026-05-01

- **Features**

  - Default search policy selector in agent creation form

- **Improvements**

  - Default search policy changed from semantic to hybrid
  - Human-readable agent names on all Prometheus metrics; consistent `agent_id` dimension across all KPI actors
  - New `llm.call_latency_ms` metric for per-model Grafana panels
  - Automatic retry on transient gateway errors for Mistral-hosted models
  - Clearer error messages on AI service unavailability (502 / 503)
  - Fix Langfuse observation latency unit (field is in seconds, not milliseconds)

- **Bug Fixes**
  - Fix SQL agent not listing tables when directly queried and responding in the wrong language
  - Fix DOCX embedded image processing to match PDF and PPTX behavior

**v1.5.0** — 2026-04-24

- **Features**

  - Allow knowledge base of agent to be scoped at agent creation
  - Add join team mail to link on the teams marketplace
  - Add mandatory CGU full screen modal (#1531)
  - Add rich PPTX multimodal on basic react agent v2 with vector search tool (#1529)
  - Add Vertex Model Garden for embedding models & update MODEL_CONFIGURATION.md (#1525)

- **Improvements**
  - Improve temporal worker concurrency and add appropriate metrics (#1521)

**v1.4.1** — 2026-04-13

- **Bug Fixes**
  - Typo on personal team name
  - Public team displayed in sidebar even when you're not a member
  - Personal conversation not listed in personal space
  - Image link in markdown render using internal Minio address instead of ingress

**v1.4.0** — 2026-04-10

- **Summary**

  This release introduces the first full v2 agent stack for production use (ReAct + Graph), with a cleaner configuration model based on catalogs and a simplified agent creation flow. It keeps backward compatibility for existing v1 agents while preparing multimodal model selection (chat, language, embedding, image) through policy-based routing. It also ships a new Marketplace, team-scoped conversations, Alembic-based database migrations, and significant improvements to the ingestion pipeline and UI.

- **Features**

  - Add v2 ReAct profiles so a generic agent can be specialized with default prompt, MCP servers, and approval policy
  - Allow generic v2 ReAct agents to consume UI-configured MCP tools at runtime
  - Add a geo demo v2 profile and structured geo/link capability support for ReAct tool outputs
  - Add the first executable GraphAgentDefinition runtime contract with typed state, node handlers, tool calls, HITL resume, and structured final output
  - Add catalog-based model routing policies with deterministic matching (`capability`/`purpose`/`operation` + team/user/agent scope)
  - Add dedicated catalog files for models, agents, and MCP servers (`models_catalog.yaml`, `agents_catalog.yaml`, `mcp_catalog.yaml`)
  - Add support for Human In the Loop for react agent (#1207)
  - Add Alembic to handle Postgres and Sqlite migrations across all backends (#1409, #1451, #1452)
  - Implement new navigation and frontend team separation (#1345)
  - Implement new team settings
  - Implement new user settings
  - Rework agent page
  - Add a marketplace menu with team exploration pages (#1410)
  - Scope conversations by teams and fix personal team workflow (#1462)
  - Setup branding in new UI (#1482)
  - Add Prometheus agent and related KF MCP endpoints (#1340)
  - Add Clickhouse as vector store (#1255)
  - Add support for VertexAI (#1254)
  - Add PostgreSQL checkpointer backend for durable agentic runs (#1281)
  - Add Fred filesystem completion (#1434)
  - Add vision PPTX enrichment pipeline (#1419)
  - Add stateless connection support with MCP protocol (#1417)

- **Improvements**

  - Move default v2 agent prompts to packaged Markdown resources
  - Move ReAct profile selection to agent creation so admins choose a starting profile or custom class up front
  - Replace the experimental graph endpoint with a dedicated v2 inspection endpoint and model
  - Improve MCP runtime resilience with retry and short backoff on transient connection failures
  - Improve the debug drawer with sanitized runtime context, grouping by exchange, per-exchange copy, and local scrolling
  - Keep startup compatibility: when catalogs are absent, runtime falls back to legacy `configuration.yaml` sections
  - Document Helm wiring for optional catalog mounts and env overrides
  - Remove A2A proxy registration/card flow from backend and UI to simplify the runtime surface
  - Added configurable start-to-close timeout for Temporal ingestion activities (#1307)
  - Full page OCR on medium PDF ingestion profile (#1444)
  - Improve PDF markdown extraction for medium/rich profiles (#1320)
  - Improve PPTX processor (#1349)
  - Remove unnecessary packages from knowledge-flow Docker image (#1258)
  - Split embedding processing into more batches (#1461)
  - Add metrics to knowledge-flow worker (#1450)
  - Implement correct delta streaming protocol (#1439)
  - Wrap AgentToolsSelection and TuningForm with memo to reduce lag in agent form (#1479)

- **Bug Fixes**
  - Fix duplicate assistant bubbles during streamed tool-based exchanges
  - Fix transient duplicate user messages during optimistic send and server echo reconciliation
  - Fix restored ReAct tool-call history so multi-turn conversations resume correctly after tool usage
  - Fixed OpenSearch vectorization failures on large ingestions by splitting document indexing into multiple batches that respect bulk_size (#1299)
  - Fixed ingestion regression when using the standalone mode (#1329)
  - Fix support for docling_parse PDF backend due to deprecation of dlparse_v4 (#1309)
  - Fix missing image processors in local and production deployments (#1326, #1327)
  - Fix missing i18n translation keys (#1404, #1319)
  - Fix ingestion error when embeddings count exceeds bulk size (#1305)
  - Fix automatically create vector index with vector dims inferred from embedding model (#1289)
  - Fix starlette file header encoding with latin-1 codec (#1493)

**v1.3.0** — 2026-03-04

- **Summary**

  This release introduces real-time agent response streaming in the UI and adds Human In the Loop support for react agents. It also hardens production deployments by removing exposed API documentation endpoints and fixes file download permissions and image rendering issues in production mode.

- **Features**

  - Stream agent response in the UI
  - Add support for Human In the Loop for react agent (#1207)

- **Improvements**

  - Remove FastAPI /docs /redoc /openapi.json from production images (#1242)
  - improve opensearchops mcp endpoints for cluster debugging new routes better route description (#1239)

- **Bug Fixes**
  - Fix permission problem when downlading file generated by agents (like Kelia) in production mode (#1238)
  - Fix images not displayed in documents markdown preview in production mode (#1245)

**v1.2.7** — 2026-02-26

- **Summary**

  This release focuses on reliability and security. Mermaid diagram rendering has been significantly improved with robust error handling and clean fallbacks. Vector search security is tightened so agents only access vectors they are authorized to see.

- **Improvements**

  - Improve Mermaid diagram rendering with clean fallback and scoped HTML checks (#1206,#1211)
  - Create a proper KF markdown media client method and fix sync function calls (#1214)

- **Bug Fixes**
  - Fix vector search returning all vectors when agent has no authorized tags (#1225)
  - Fix editor permission to receive ingestion updates (#1212)

**v1.2.6** — 2026-02-22

- **Summary**

  This release focuses on stability, offline compatibility, and team features. It introduces the Aegis agent, improves offline deployment support (Dockerfiles, knowledge flow), and refines team-based vector search and agent selection. It also includes significant updates to dependencies (removing unstructured) and fixes for PDF loading and SVG processing.

- **Features**

  - Add Aegis agent (#1166,#1182)
  - Add k3d configuration (#1174)
  - Add team filter in vector search and rework agent selection with team (#1158)
  - Improve pipeline initialisation and deliver new test tool (#1152)
  - Viewers can CRUD attachments (#1176)

- **Improvements**

  - Remove unstructured dependency and update dependencies for security (#1202)
  - Make knowledge flow and Dockerfiles work in truly offline environments (#1163,#1184)
  - Move cv skill detection and refactor agent architecture (#1185)
  - Rename default agentic secret m2m env var (#1186)
  - Config storage for Raph & Kellia and move to async utils (#1197)

- **Bug Fixes**
  - Fix failure of pdf loading (#1192)
  - Fix svg images breaking ingestion process (#1172)
  - Fix metric kpi loading regression (#1154)
  - Fix conversation switches and remove agent_name (#1156)
  - Fix frontend settings in helm values (#1171)
  - Fix crossencoder_model in helm values
  - Fix cannot read properties of undefined in coming soon page (#1159)

**v1.2.5** — 2026-02-14

- **Summary**

  This releases brings in key performance improvements. Temporal is now fully supported
  for running ingestion workloads. Knowledge flow and agentic have been rendered
  asynchronous and equipped with additional performance metrics.

  In terms of feature, Fred now allow teams to share corpus and agents.
  Fred ships with an integrated benchmark tools.
  Last, psotgres (sqlite or real postgres) is now used for persistence. Support for
  duckdb has been removed.

- **Features**
  d

  - add missing kpi (#1129)
  - add frontend properties to hide enable/disable agent button (#1139)
  - allow admin to set class path of agent when creating them (#1133)
  - Improve jira agent (#1137)
  - make agent private + allow team to own agents (#1114)
  - Use temporal as a processing backend for general corpus & fast(attachments) pipeline execution (#1084)
  - make all postgres connectors truly async (#1104)

- **Improvements**

  - Execute temporal workflows concurrently and handle errors properly (#1127)
  - add option to pass minio public url + use it to create presigned url (#1111)

- **Bug Fixes**
  - fixed temporal in distributed settings (#1146)
  - refactor agent manager to work with multi workers/replicas (#1122)

**v1.2.4** — 2026-02-02

- **Summary**

  This relase brings in two major features: the support for interrupt to cleanly implement human in the loop
  and a clean support for a shared filesystem, exposde to agnt using a well defined workspace
  concept. This allow configuration files or working files to be cleanly exchanged between admins, users
  and agents.

- **Features**

  - new KPIs and bench logging, finer grain http outgoing configurability (#1061)

- **Improvements**
  - handling of token expiry (#1061)

---

**v1.2.3** — 2026-01-25

- **Summary**
  This release bring in new KPIs, a bench tools to stress the agentic fred backend. As part of KPIs and performance improvements,
  the various langchain dependencies have been updated:

  - "langchain>=1.2.7",
  - "langchain-community>=0.4.1",
  - "langchain-mcp-adapters>=0.2.1",
  - "langchain-core>=1.2.7",
  - "langchain-ollama>=1.0.1",
  - "langchain-openai>=1.1.7",
  - "langchain-text-splitters>=1.1.0",
  - "langchain-postgres>=0.0.16",

- **Features**

  - new KPIs and bench logging, finer grain http outgoing configurability (#1059)
  - new bench tools (#1049)
  - new core temporal agentic API (#1038)

- **Improvements**
  - use of shared http clients (#1055)
  - reshaping of prometheus metrics (#1023)
  - updated langchain version to latest (#1059)
  - improve applicative KPIs (#1066)

**v1.2.2** — 2026-01-23

- **Summary**
  This release bring in UI improvments in particular allow agents to have the UI display their options
  on a nicer and more ergonomic conversation right side panel.

  - **Features**

    - allow per document search (#1022)
    - leverage unstructured for attachement files processing (#1012)
    - added Log Genius agent (#1004)

  - **Bug fixes**
    - fixe the delete UI issue not refreshin (#1026)
    - UI improvements (#1015,#999,#1014)

**v1.2.1** — 2026-01-16

- **Features**

  - add favicon override front setting (#987)

- **Improvements**

  - use kpi store to expose prometheus metrics (#983)
  - batch "load more" calls to max 500 docs and paginate long user chat messages (#975)

- **Bug fixes**
  - fix the dot loader (#986)
  - fix UI leak when selecting a library affecting other conversations (#981)

---

**v1.2.0** — 2026-01-10

This release brings in a major UI revamp. This revamp has been proposed and designed
by the Prism team to make Fred evolve towards a state-of-the-art agentic orchestration platform.

- **Improvements**
  - Side bar now integrated into the main left side bar. (#976)

---

**v1.1.3** — 2026-01-09

- **Summary**

  This release brings in kpi, language and logging improvments to facilitate operations.
  It also leverage the rebac feature to start proposing a clean sresource sharing policy.
  Please not the rebac coverage is not yet complete and will be fully delivered in a future
  major release.

- **Improvements**

  - reduce log verbosity (#963)
  - log and update the vector search mapping for attachements required fields (#964)
  - take into account frontend language (#962)

- **Bug fixes**
  - fixed the missing attachement file number in the UI (#966)
  - fixed the error preview attached files from the 'My Files' area (#965)
  - removed the display button fro user files list (#969)
  - prevent viewer to share libraries in turn with others (#972)

---

**v1.1.2** — 2026-01-08

- **Summary**
  - Dynamic ReAct agents now support source citations, and agent code inspection works for all agents (#950).
- **Features**

  - Add source citation support to dynamic ReAct agents (#950)
  - Fix agent code inspection to display source for all agents (#950)

- **v1.1.1** — 2026-01-07

  - **Summary**
    - This release completes the support for per conversation attachements, and improve the capabilities of dynamic agents.
  - **Features**
    - Dynamic agent can now leverage the chat options to benefit from depp searchn attachements library scoping (#941)
    - New duckdb and opensearch connectors to manage per conversation attachments (#941)

- **v1.1.0** — 2026-01-04
  - **Summary**
    - New PostgreSQL/pgvector option so Fred can run fully without OpenSearch, plus in-UI Mermaid rendering for agent replies.
    - This version provides full support of per conversation attachments. Attached files are vectorized using lite markdown processors.
    - The Rico agent expose now a first deep search capability that leverage the Rico Senior document agent.
  - **Features**
    - Add a Postgres-first deployment path (metadata + vectors) across knowledge-flow and agentic backends (#933)
    - Surface vector backend details (pgvector or OpenSearch) in the admin views (#933)
    - Rag support for per conversation attachements files
  - **Bug fixes**
    - Fix Mermaid diagrams rendering in chat by generating safe SVG previews and stabilizing layout (#933)
  - **Impact**
    - Teams can choose a single Postgres stack for persistence; diagrams now display cleanly without layout jumps.

---

- **v1.0.9** — 2025-12-09
  - **Summary**
    - Corrected the OpenSearch k-NN query to use the proper `{ knn: … }` structure with filters inside the k-NN block, avoiding sub-optimal or inconsistent results.
  - **Features**
    - Select multiple chat contexts (#890)
    - Provide feedback on downloads (#892)
  - **Bug fixes**
    - Fixed the OpenSearch vector search query (#888)
  - **Impact**
    - Improved relevance, faster filtered searches, and full compatibility with OpenSearch 2.19+.

---

- **v1.0.8** — 2025-12-08
  - **Summary**
    - Added a selector for corpus-only, general-knowledge-only, or hybrid search for RAG agents.

---

- **v1.0.7** — 2025-12-06
  - **Summary**
    - Production-hardening for RAG agents (e.g., Rico) with corpus toggles and keyword selection.
  - **Features**
    - Major improvements including the RAG expert (#874)
    - Persist MCP & agent deletion across redeployments (#872)
    - Ignore all files starting with `ignore_` in git

---

- **v1.0.6** — 2025-12-04
  - **Summary**
    - Preview image versioning and cleaner deletion flows.
  - **Features**
    - Improve robustness of UI and audit with many documents (#873)
    - Update tabular controller for security and performance issues (#868)
  - **Bug fixes**
    - Delete documents cleanly in all backend storage (#870)

---

- **v1.0.5** — 2025-12-03
  - **Summary**
    - MCP hub improvements.
  - **Features**
    - Add MCP servers store and stdio support (#863)
  - **Bug fixes**
    - Fix selected MCP servers (#865)
    - Fix chart values `mcp.servers` with id and name (#861)

---

- **v1.0.4** — 2025-12-01
  - **Summary**
    - Internal release.

---

- **v1.0.3** — 2025-12-01
  - **Summary**
    - OpenSearch mapping tolerance updates.
  - **Features**
    - Improve error handling with respect to guardrails (#860)
    - Display MCP servers as cards with switches (#848)
    - Add vectors and chunks visualizations in Datahub (#852)
    - Give agents a mini filesystem (dev local, prod MinIO) with list/read/write/delete (#835)
  - **Bug fixes**
    - Fix agentfs (#849)
    - Non-recursive doc count in DocumentTreeLibrary (#858)
    - Fix the new chunk vector UI when security is enabled (#856)
    - Add back role in agent selector chip and improve layout (#854)

---

- **v1.0.2** — 2025-11-27
  - **Summary**
    - Official OpenSearch support with documentation.
  - **Features**
    - Add documents count for collection (#838)
    - Improve logo rendering (#837)
    - Improve pipeline drawer and add descriptions to processors (#833)
    - Add a Neo4j MCP connector to support graph-based RAG strategies (#812)
    - Change MCP agent to be a more generic agent (#829)
    - Fred academy changes after the 2011 hackathon (#828)
    - Adapt configuration of values.yaml for openfga (#822)
    - Add an academy streetmap agent (#823)
  - **Bug fixes**
    - Fix config file env variable regression (#843)
    - Fix missing async functions for ingestion (#832)

---

- **v1.0.1** — 2025-11-19
  - **Summary**
    - Internal release: v1.0.1.

---

- **v1.0.0** — 2025-11-03
  - **Summary**
    - Major release aligning the codebase with the latest LangChain versions; supersedes v0.0.9 and unlocks the newest LLM capabilities.
  - **Features**
    - Use the latest stable LangChain/LangGraph version (#737)
