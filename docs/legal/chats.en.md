# How your chats are handled (draft)

> Draft. Not linked from the app until a lawyer has reviewed it. [REVIEW] marks a place to check or decide.

Last updated: [REVIEW] (the publication date)

This page explains how Wakeline stores the AI chats you add (your "chats"), where it sends them, and how you can delete them.

## In short

- Wakeline stores only the chats you add. It never fetches anything from the AI services you use on its own.
- The text of your chats is stored encrypted.
- To give chats titles, summaries and themes, and to build quizzes and connections, Wakeline sends parts of your chats and notes to an AI company (Anthropic). Email addresses, phone numbers, names with titles and the like are masked in chats before sending (English names only in part; notes are not masked).
- Anthropic's terms say it does not train its models on the data sent to it.
- A chat stays yours alone until you choose to share it. Quiz results are never shown to anyone else, even after you share.
- You can export or delete your data at any time.

## 1. What is stored

| Item | Content | How it is stored |
|---|---|---|
| Chat text | Your messages and the AI's replies | Compressed, then encrypted with AES-256-GCM |
| Chat titles, summaries and themes | Set by the AI or by Wakeline, or edited by you | Not encrypted |
| Text features | Numbers used to find similar chats and notes (embeddings) | Not encrypted. They are not designed to be turned back into text, but we cannot say this is impossible [REVIEW] |
| Notes, parts and templates, map layout | What you wrote and arranged | Not encrypted |
| Quiz questions, answers and results | The AI's questions, your answers, the AI's assessment | Not encrypted |
| Activity record | Buttons you pressed, your reactions to the AI's results, your feedback | Included in your export |
| Account | Name, email address, language setting | Passwords are never stored as they are, only as scrypt hashes |
| Sign-in token | A browser cookie (`wl_session`, 30 days) | Only a hash of the token is stored |
| Usage counts | Per day, person and kind: how often the AI was used and its tokens, how often screens were used | No content is kept |
| Sign-up source | A keyed hash of the connecting address, used to count sign-ups | Deleted after 48 hours |
| Link tokens | Password reset links (1 hour; 24 hours when the operator issues one) and email confirmation links (24 hours) | Only hashes are stored; deleted once used |

## 2. Where it is stored

| Company | Role | Location |
|---|---|---|
| Supabase | Database (everything in the table above) | Tokyo (ap-northeast-1) |
| Vercel | Servers that run the app | Tokyo (hnd1). How long and where Vercel keeps access logs and the like: [REVIEW] |

- The encryption key is kept in the server settings, separate from the database.
- How long database backups are kept: [REVIEW] (depends on the Supabase plan).

## 3. What is sent to the AI

The AI inside Wakeline uses Anthropic's API. Data is sent only in these cases:

| When | What is sent |
|---|---|
| You add a chat | The chat (your messages in full, the AI's replies shortened; up to 7,000 characters in total), the names and examples of your existing themes, and the titles and contents of up to 5 similar notes |
| Your first import sorts chats into themes | A title or first message (up to 40 characters) |
| You save a note | That note, and the titles and contents of up to 4 similar notes |
| You share to a group | The title (to choose a category) |
| You use "Analysis" on the map | The titles and contents of the chosen item and similar items |
| You take a quiz | What you asked in that theme, the titles and contents of your notes, your answer, and the AI's replies (up to 6,000 characters per chat) |

- **Masked before sending**: in chats, email addresses, phone numbers, postal codes, card numbers, names with titles such as "Mr. Tanaka" or 「田中さん」, and some English names. Masking applies only to what is sent; the stored text stays as it was.
  - On your first import you can choose whether to mask (masking is on by default).
  - **Note contents are sent without masking** [REVIEW: whether to mask notes too].
- **Not always masked**: Japanese names without titles, names that are not English, names spelled like ordinary words, and terms only used inside your company. Remove anything you need to keep secret before adding it.
- **How Anthropic handles it**: Anthropic's Commercial Terms (effective June 17, 2025) say it may not train models on the data sent (inputs and outputs).
  - How long Anthropic keeps the data sent: [REVIEW] (check Anthropic's published documents, including longer retention to prevent misuse)
  - Which countries Anthropic processes the data in (whether outside Japan), and whether consent or notice for transfer to a third party abroad is required: [REVIEW]
- Text features (embeddings) are computed on Wakeline's own servers and are not sent anywhere.

## 4. Email

When email sending is set up, Wakeline sends email through a service called Resend. Only your email address and the text of the email with the link are passed to it. Where Resend processes data and how long it keeps it: [REVIEW].

## 5. Browser extension

- The extension reads the chat in the open tab and sends it to Wakeline only when you press its button. If you have selected text, only the selected text is sent.
- It sends only to the Wakeline URL in the extension's settings. It sends what it reads nowhere else.
- The extension holds a key made just for you. You can replace the key in Wakeline at any time.

## 6. When you share to a group

- Everyone in that project can see what you share, along with your name.
- Sharing makes a copy, with personal information masked. You can check the content before you share.
- **Deleting your own chat or note does not delete the shared copy.** There is currently no way to withdraw a shared copy yourself [REVIEW: build a withdraw feature, or have the operator delete copies on request].
- Quiz results and how well you understand something are never shown to project members. They are never used to compare people.

## 7. What the operator sees

- The operator can access the database to deal with problems and to count usage.
- Usage counts are only numbers (how many people added chats, how often features were used). The operator does not look at content for this.
- Chat text is encrypted, but the key is on the server, so the operator is not technically unable to read it. The operator looks at content only when you ask, when the law requires it, or to investigate misuse [REVIEW].

## 8. Export and deletion

- **Export**: on the "AI chats" screen, under "Export and delete data", choose "Export all" to save your chats, notes and activity record as JSON.
- **Deletion**: on the same screen you can delete chats one at a time, by theme, or all at once. Deleted chats cannot be restored. Notes you wrote from a chat remain.
- **Deleting your account**: there is currently no way to leave from the app. Contact the operator and your account will be deleted [REVIEW: contact details, how many days, whether to build a leave feature].
- After deletion, data remains in database backups for as long as backups are kept [REVIEW].

## 9. How long data is kept

- Chats, notes and the like: until you delete them.
- Sign-up source hashes: 48 hours.
- Sign-in tokens: 30 days (deleted when you sign out).
- Usage counts: [REVIEW: decide a period].
- Accounts that have not been used for a long time: [REVIEW].

## 10. Changes and contact

- When this page changes, you will be told in the app [REVIEW: how, and how many days in advance].
- Contact: [REVIEW]
- Operator: [REVIEW] (name and address as the business handling personal information under Japan's Act on the Protection of Personal Information)
