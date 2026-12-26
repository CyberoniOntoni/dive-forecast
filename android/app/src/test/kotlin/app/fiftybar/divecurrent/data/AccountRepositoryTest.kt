package app.fiftybar.divecurrent.data

import app.fiftybar.divecurrent.data.api.ApiException
import app.fiftybar.divecurrent.data.api.ApiReportWays
import app.fiftybar.divecurrent.data.api.DiveCurrentApi
import app.fiftybar.divecurrent.data.api.ReportRequest
import app.fiftybar.divecurrent.data.session.Session
import app.fiftybar.divecurrent.data.session.SessionStorage
import app.fiftybar.divecurrent.data.session.SessionStore
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runTest
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test

class AccountRepositoryTest {
  private val server = MockWebServer()
  private val storage = MemoryStorage()
  private var nowMs = 1_000L
  private lateinit var account: AccountRepository

  @Before
  fun setUp() {
    server.start()
    account = AccountRepository(DiveCurrentApi(server.url("/").toString()), SessionStore(storage) { nowMs })
  }

  @After fun tearDown() = server.shutdown()

  private fun reply(code: Int, body: String) = MockResponse().setResponseCode(code).setBody(body)

  @Test
  fun `signs in with the emailed code and keeps the token, never the email`() = runTest {
    server.enqueue(reply(200, """{"apiVersion":1,"newUser":true}"""))
    server.enqueue(reply(200, """{"apiVersion":1,"token":"t.sig","nickname":"Manta","expiresAt":9000}"""))
    assertTrue(account.requestCode(" diver@example.com ").newUser)
    val sent = server.takeRequest()
    assertEquals("/api/v1/sign-in/code", sent.path)
    assertTrue(sent.getHeader("Content-Type")!!.startsWith("application/json"))
    assertEquals("""{"email":"diver@example.com"}""", sent.body.readUtf8())

    account.signIn("diver@example.com", "12 34 56", "Manta")
    assertEquals("""{"email":"diver@example.com","code":"123456","nickname":"Manta","acceptTerms":true}""", server.takeRequest().body.readUtf8())
    assertEquals(Session("t.sig", "Manta", 9000), storage.saved)
    assertEquals("Manta", account.sessions.session.value?.nickname)
  }

  @Test
  fun `makes, changes and deletes a plan with the token, and forgets the token on a 401`() = runTest {
    account.sessions.set(Session("t.sig", "Manta", 9000))
    val body =
      app.fiftybar.divecurrent.data.api.PlanBody(
        title = "Ari weekend",
        notes = null,
        boatSpeedKn = 10.0,
        days = listOf(
          app.fiftybar.divecurrent.data.api.PlanDayBody(
            "2026-10-03",
            listOf(app.fiftybar.divecurrent.data.api.PlanStopBody("furana-south", "09:00", want = "incoming")),
          )
        ),
      )
    server.enqueue(reply(201, """{"apiVersion":1,"id":"Kq7vHtmWpdNrcXfa"}"""))
    assertEquals("Kq7vHtmWpdNrcXfa", account.savePlan(null, body))
    val created = server.takeRequest()
    assertEquals("POST", created.method)
    assertEquals("/api/v1/plans", created.path)
    assertEquals("Bearer t.sig", created.getHeader("Authorization"))
    assertEquals(
      """{"title":"Ari weekend","boatSpeedKn":10.0,"days":[{"date":"2026-10-03","stops":[{"siteId":"furana-south","time":"09:00","want":"incoming"}]}]}""",
      created.body.readUtf8(),
    )

    server.enqueue(reply(200, """{"apiVersion":1,"id":"Kq7vHtmWpdNrcXfa"}"""))
    account.savePlan("Kq7vHtmWpdNrcXfa", body)
    val changed = server.takeRequest()
    assertEquals("PUT", changed.method)
    assertEquals("/api/v1/plans/Kq7vHtmWpdNrcXfa", changed.path)

    server.enqueue(reply(200, """{"apiVersion":1,"id":"Kq7vHtmWpdNrcXfa","deleted":true}"""))
    account.deletePlan("Kq7vHtmWpdNrcXfa")
    val deleted = server.takeRequest()
    assertEquals("DELETE", deleted.method)
    assertEquals("/api/v1/plans/Kq7vHtmWpdNrcXfa", deleted.path)

    server.enqueue(reply(400, """{"error":{"code":"bad_request","message":"Give the plan a title"}}"""))
    try {
      account.savePlan(null, body)
      fail("expected bad_request")
    } catch (e: ApiException.Server) {
      assertEquals("Give the plan a title", e.message)
    }

    server.enqueue(reply(401, """{"error":{"code":"unauthorized","message":"Sign in again."}}"""))
    try {
      account.editablePlan("Kq7vHtmWpdNrcXfa")
      fail("expected signed out")
    } catch (_: SignedOutException) {
      assertNull(account.sessions.current())
    }
  }

  @Test
  fun `files a report with the bearer token`() = runTest {
    account.sessions.set(Session("t.sig", "Manta", 9000))
    server.enqueue(
      reply(
        201,
        """{"apiVersion":1,"report":{"id":"r1","siteId":"banana-reef","time":"2026-11-15T08:00","direction":"outgoing","strength":"mild"},
          "award":{"points":15,"reasons":["report","fresh"],"uncounted":null,"line":"+15 points: report 10, filed soon after the dive 5."}}""",
      )
    )
    val saved = account.fileReport("banana-reef", ReportRequest("2026-11-15T08:00", "outgoing", "mild"))
    assertEquals("+15 points: report 10, filed soon after the dive 5.", saved.award?.line)
    val request = server.takeRequest()
    assertEquals("/api/v1/sites/banana-reef/reports", request.path)
    assertEquals("Bearer t.sig", request.getHeader("Authorization"))
    assertEquals("""{"time":"2026-11-15T08:00","direction":"outgoing","strength":"mild"}""", request.body.readUtf8())

    // A form that said "Incoming" and "Outgoing" says so.
    server.enqueue(reply(400, "{}"))
    runCatching { account.fileReport("banana-reef", ReportRequest("2026-11-15T08:00", "outgoing", "mild", ApiReportWays("", "Incoming", "Outgoing").sentHeading)) }
    assertEquals("""{"time":"2026-11-15T08:00","direction":"outgoing","strength":"mild","heading":null}""", server.takeRequest().body.readUtf8())
    assertNull(ApiReportWays("", "Running N", "Running S").sentHeading)
  }

  @Test
  fun `forgets the token when the server says it no longer works`() = runTest {
    account.sessions.set(Session("t.sig", "Manta", 9000))
    server.enqueue(reply(401, """{"error":{"code":"unauthorized","message":"Sign in again."}}"""))
    try {
      account.fileReport("banana-reef", ReportRequest("2026-11-15T08:00", "outgoing", "mild"))
      fail("expected SignedOutException")
    } catch (_: SignedOutException) {}
    assertNull(account.sessions.session.value)
    assertNull(storage.saved)
  }

  @Test
  fun `shows the server's words for a refused report and keeps the session`() = runTest {
    account.sessions.set(Session("t.sig", "Manta", 9000))
    server.enqueue(reply(400, """{"error":{"code":"bad_request","message":"Report dives from the last 14 days."}}"""))
    try {
      account.fileReport("banana-reef", ReportRequest("2026-10-01T08:00", "outgoing", "mild"))
      fail("expected ApiException")
    } catch (e: ApiException.Server) {
      assertEquals("Report dives from the last 14 days.", e.message)
    }
    assertEquals("Manta", account.sessions.session.value?.nickname)
  }

  @Test
  fun `an expired token reads as signed out without asking the server`() = runTest {
    account.sessions.set(Session("t.sig", "Manta", 9000))
    nowMs = 10_000L
    assertNull(account.me())
    assertNull(account.sessions.session.value)
    assertEquals(0, server.requestCount)
  }

  @Test
  fun `takes a nickname changed on the web`() = runTest {
    account.sessions.set(Session("t.sig", "Manta", 9000))
    server.enqueue(reply(200, """{"apiVersion":1,"nickname":"Manta Ray","points":40,"monthPoints":20,"reports":2}"""))
    assertEquals(40, account.me()?.points)
    assertEquals("Manta Ray", storage.saved?.nickname)
  }

  @OptIn(ExperimentalCoroutinesApi::class)
  @Test
  fun `only a sign-out the diver chose says so, not a 401 or an expired token`() = runTest {
    // The plan copies kept for the boat are dropped on this signal: a sign-in lapsing at sea must not take them.
    var events = 0
    backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) { account.signedOutByDiver.collect { events++ } }
    account.sessions.set(Session("t.sig", "Manta", 9000))
    server.enqueue(reply(401, """{"error":{"code":"unauthorized","message":"Sign in again."}}"""))
    try {
      account.fileReport("banana-reef", ReportRequest("2026-11-15T08:00", "outgoing", "mild"))
      fail("expected SignedOutException")
    } catch (_: SignedOutException) {}
    account.sessions.set(Session("t.sig", "Manta", 9000))
    nowMs = 10_000L
    assertNull(account.me())
    assertEquals(0, events)

    nowMs = 1_000L
    account.sessions.set(Session("t.sig", "Manta", 9000))
    account.signOut()
    assertEquals(1, events)
  }

  @Test
  fun `signs out everywhere, then forgets the token`() = runTest {
    account.sessions.set(Session("t.sig", "Manta", 9000))
    server.enqueue(reply(200, """{"apiVersion":1}"""))
    account.signOutEverywhere()
    assertEquals("/api/v1/sign-out-everywhere", server.takeRequest().path)
    assertNull(account.sessions.session.value)
  }

  @Test
  fun `deletes the account with the token, then forgets it`() = runTest {
    account.sessions.set(Session("t.sig", "Manta", 9000))
    server.enqueue(reply(200, """{"apiVersion":1,"deleted":true}"""))
    account.deleteAccount()
    val sent = server.takeRequest()
    assertEquals("DELETE", sent.method)
    assertEquals("/api/v1/me", sent.path)
    assertEquals("Bearer t.sig", sent.getHeader("Authorization"))
    assertNull(account.sessions.session.value)
  }

  @Test
  fun `keeps the token when deleting fails for another reason`() = runTest {
    account.sessions.set(Session("t.sig", "Manta", 9000))
    server.enqueue(reply(500, """{"apiVersion":1,"error":{"code":"server_error","message":"Try again."}}"""))
    try {
      account.deleteAccount()
      fail("expected the server's error")
    } catch (_: ApiException.Server) {}
    assertEquals("t.sig", account.sessions.session.value?.token)
  }

  @Test
  fun `reports content and blocks a diver with the token`() = runTest {
    account.sessions.set(Session("t.sig", "Manta", 9000))
    server.enqueue(reply(201, """{"apiVersion":1,"sent":true}"""))
    account.report(app.fiftybar.divecurrent.data.api.FlagBody("review", siteId = "s1", nickname = "Rude", reason = "hate"))
    val flag = server.takeRequest()
    assertEquals("/api/v1/flags", flag.path)
    assertEquals("""{"kind":"review","siteId":"s1","nickname":"Rude","reason":"hate"}""", flag.body.readUtf8())

    server.enqueue(reply(200, """{"apiVersion":1,"blocked":true}"""))
    account.block("Rude", true)
    val block = server.takeRequest()
    assertEquals("POST", block.method)
    assertEquals("/api/v1/divers/Rude/block", block.path)

    server.enqueue(reply(200, """{"apiVersion":1,"blocked":false}"""))
    account.block("Rude", false)
    assertEquals("DELETE", server.takeRequest().method)

    server.enqueue(reply(200, """{"apiVersion":1,"acceptedTerms":true}"""))
    account.acceptTerms()
    assertEquals("/api/v1/me/terms", server.takeRequest().path)
  }

  @Test
  fun `reads whose site it is and whom the diver blocked, for the site page`() = runTest {
    account.sessions.set(Session("t.sig", "Manta", 9000))
    server.enqueue(
      reply(200, """{"apiVersion":1,"nickname":"Manta","points":0,"monthPoints":0,"reports":0,"addedSiteIds":["pin"],"blocked":["Rude"]}""")
    )
    assertEquals(true to setOf("rude"), account.siteViewer("pin"))
    // Offline or a server error: the last answer stands, so a blocked adder's notes stay hidden.
    server.enqueue(reply(503, """{"apiVersion":1,"error":{"code":"unavailable","message":"Down."}}"""))
    assertEquals(true to setOf("rude"), account.siteViewer("pin"))
    assertEquals(setOf("rude"), storage.saved?.blocked)
    // A block made in the app joins the kept list straight away, so offline it holds too.
    server.enqueue(reply(200, """{"apiVersion":1,"nickname":"Loud","blocked":true}"""))
    account.block("Loud", true)
    assertEquals(setOf("rude", "loud"), storage.saved?.blocked)
    account.signOut()
    assertEquals(false to emptySet<String>(), account.siteViewer("pin"))
  }

  @Test
  fun `reads a site's text history, with the token when signed in and without it when not`() = runTest {
    val body =
      """{"apiVersion":1,"siteId":"kuda-thila","siteName":"Kuda Thila","revisions":[{"id":"e2","nickname":null,"at":"2026-11-25T04:12:09.000Z","reverted":false,
      "changes":[{"field":"description","label":"About the site","cleared":false,"diff":[{"kind":"same","text":"A small "},{"kind":"removed","text":"reef"},{"kind":"added","text":"thila"}]}]}],
      "startedWith":["About the site"],"future":1}"""
    server.enqueue(reply(200, body))
    val history = account.siteHistory("kuda-thila")
    val sent = server.takeRequest()
    assertEquals("/api/v1/sites/kuda-thila/history", sent.path)
    assertNull(sent.getHeader("Authorization"))
    val revision = history.revisions.single()
    assertNull(revision.nickname)
    assertEquals(listOf("same", "removed", "added"), revision.changes.single().diff.map { it.kind })
    assertEquals(listOf("About the site"), history.startedWith)

    account.sessions.set(Session("t.sig", "Manta", 9000))
    server.enqueue(reply(200, body))
    account.siteHistory("kuda-thila")
    assertEquals("Bearer t.sig", server.takeRequest().getHeader("Authorization"))
  }

  @Test
  fun `a 401 for an older token leaves a newer sign-in alone`() = runTest {
    account.sessions.set(Session("old.sig", "Manta", 9000))
    // The answer comes back after the diver has signed in again with a new token.
    server.dispatcher =
      object : okhttp3.mockwebserver.Dispatcher() {
        override fun dispatch(request: okhttp3.mockwebserver.RecordedRequest): MockResponse {
          account.sessions.set(Session("new.sig", "Manta", 9000))
          return reply(401, """{"error":{"code":"signed_out","message":"Sign in again."}}""")
        }
      }
    try {
      account.fileReport("kuda-haa", ReportRequest("2026-11-15T09:00", "incoming", "mild"))
      fail("expected a signed-out answer")
    } catch (_: SignedOutException) {}
    assertEquals("new.sig", account.sessions.current()?.token)
  }

  @Test
  fun `a photo sent again carries the same key, and another photo its own`() {
    val key = DiveCurrentApi.photoKey(byteArrayOf(1, 2, 3))
    // What the server takes for a photo id (lib/site-photos.ts).
    assertTrue(Regex("[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}").matches(key))
    assertEquals(key, DiveCurrentApi.photoKey(byteArrayOf(1, 2, 3)))
    assertTrue(key != DiveCurrentApi.photoKey(byteArrayOf(1, 2, 4)))
  }

  @Test
  fun `tells the server's time from its own answers, not from a copy kept on the way`() = runTest {
    val told = mutableListOf<Long>()
    val api = DiveCurrentApi(server.url("/").toString()) { told += it }
    val date = "Sat, 26 Dec 2026 07:00:00 GMT"
    server.enqueue(reply(200, """{"apiVersion":1,"sites":[]}""").setHeader("Date", date))
    api.sites()
    server.enqueue(reply(200, """{"apiVersion":1,"sites":[]}""").setHeader("Date", date).setHeader("Age", "240"))
    api.sites()
    assertEquals(listOf(java.time.Instant.parse("2026-12-26T07:00:00Z").toEpochMilli()), told)
  }

  private class MemoryStorage : SessionStorage {
    var saved: Session? = null

    override fun read(): Session? = saved

    override fun write(session: Session?) {
      saved = session
    }
  }

  @Test
  fun `an answer about the diver before does not land on the one signed in since`() = runTest {
    account.sessions.set(Session("old.sig", "Manta", 9000))
    server.dispatcher =
      object : okhttp3.mockwebserver.Dispatcher() {
        override fun dispatch(request: okhttp3.mockwebserver.RecordedRequest): MockResponse {
          account.sessions.set(Session("new.sig", "Turtle", 9000))
          return reply(200, """{"apiVersion":1,"id":"d1","nickname":"Manta","addedSiteIds":["a"]}""")
        }
      }
    account.me()
    assertEquals(Session("new.sig", "Turtle", 9000), account.sessions.current())
  }
}
