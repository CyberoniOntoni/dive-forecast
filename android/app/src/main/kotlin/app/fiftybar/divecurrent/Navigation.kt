package app.fiftybar.divecurrent

import androidx.compose.ui.semantics.clearAndSetSemantics
import app.fiftybar.divecurrent.data.api.ApiSite
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import app.fiftybar.divecurrent.ui.map.ShowOnMap
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Scaffold
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.lifecycle.viewmodel.navigation3.rememberViewModelStoreNavEntryDecorator
import androidx.navigation3.runtime.NavKey
import androidx.navigation3.runtime.entryProvider
import androidx.navigation3.runtime.rememberNavBackStack
import androidx.navigation3.runtime.rememberSaveableStateHolderNavEntryDecorator
import androidx.navigation3.ui.NavDisplay
import app.fiftybar.divecurrent.ui.account.AccountScreen
import app.fiftybar.divecurrent.ui.account.SignInScreen
import app.fiftybar.divecurrent.ui.appAccount
import app.fiftybar.divecurrent.ui.components.Tab
import app.fiftybar.divecurrent.ui.components.TabBar
import app.fiftybar.divecurrent.ui.map.MapScreen
import app.fiftybar.divecurrent.ui.nav.NavigatePickScreen
import app.fiftybar.divecurrent.ui.nav.NavigateScreen
import app.fiftybar.divecurrent.ui.plan.PlanEditScreen
import app.fiftybar.divecurrent.ui.plan.PlanScreen
import app.fiftybar.divecurrent.ui.plan.PlansScreen
import app.fiftybar.divecurrent.ui.scoreboard.DiverScreen
import app.fiftybar.divecurrent.ui.scoreboard.ScoreboardScreen
import app.fiftybar.divecurrent.ui.site.AddSiteScreen
import app.fiftybar.divecurrent.ui.site.SiteHistoryScreen
import app.fiftybar.divecurrent.ui.site.SiteScreen
import app.fiftybar.divecurrent.ui.site.SiteTextsScreen
import app.fiftybar.divecurrent.ui.site.PinMoveScreen

@Composable
fun MainNavigation(startPlanId: String? = null, linkedPlanId: String? = null, onLinkedPlanShown: () -> Unit = {}) {
  // A plan link the app was opened with goes on top of the map, so Back still reaches the map.
  val start: List<NavKey> = listOfNotNull(MapKey, startPlanId?.let(::PlanKey))
  val backStack = rememberNavBackStack(*start.toTypedArray())
  // A screen that leaves by itself (signed in, signed out) never pops the map: an empty back stack would crash.
  val leave: () -> Unit = { if (backStack.size > 1) backStack.removeLastOrNull() }
  // A second tap before the new screen has covered the button opens it once, not twice.
  fun push(key: NavKey) {
    if (backStack.lastOrNull() != key) backStack.add(key)
  }
  val sessions = appAccount().sessions
  // A plan link tapped while the app was already open: its page goes on top of wherever the diver was.
  LaunchedEffect(linkedPlanId) {
    val id = linkedPlanId ?: return@LaunchedEffect
    val key = PlanKey(id)
    // Already open, or its editor is (on top of its page): leave the diver where they are, edits and all.
    if (backStack.lastOrNull() != key && backStack.lastOrNull() != PlanEditKey(id)) {
      backStack.remove(key)
      backStack.add(key)
    }
    onLinkedPlanShown()
  }
  // A site page's "see it on the map": the map takes it once it is on top again.
  var showOnMap by remember { mutableStateOf<ShowOnMap?>(null) }
  // A site page being pulled down: the map under it previews the site until the pull is let go.
  var peekOnMap by remember { mutableStateOf<ShowOnMap?>(null) }
  // A tab's top screen sits right on the map (Back from it goes to the map); only there is the bar shown.
  val tab = tabOf(backStack)
  fun isTabRoot(key: NavKey) = backStack.size == 2 && backStack[1] == key
  // Reads the stack and the session at the tap, not values from the composition it was made in: Compose keeps the
  // bar's onSelect from the first composition, so a captured `tab` stayed Now and made the Now tab do nothing.
  fun select(next: Tab) {
    if (next == tabOf(backStack)) return
    while (backStack.size > 1) backStack.removeLastOrNull()
    rootOf(next, signedIn = sessions.current() != null)?.let(backStack::add)
  }
  // Swap the You tab's screen between sign-in and the account without a trip through the map.
  fun swapYou(to: NavKey) {
    backStack.removeLastOrNull()
    backStack.add(to)
  }

  Scaffold(
    // Each screen keeps its own insets; the outer scaffold only makes room for the bar.
    contentWindowInsets = WindowInsets(0),
    bottomBar = {
      // The bar grows and shrinks rather than sliding, so the room it takes changes with it: a slide keeps its full
      // height until the end and the screen under it would jump by that much when it finishes.
      AnimatedVisibility(
        visible = tab != null,
        enter = expandVertically(expandFrom = Alignment.Top) + fadeIn(),
        exit = shrinkVertically(shrinkTowards = Alignment.Top) + fadeOut(),
      ) {
        TabBar(selected = tab ?: Tab.Now, onSelect = ::select)
      }
    },
  ) { barPadding ->
    // The map is drawn once, under every screen, rather than as the stack's first entry: it stays alive (no reload on
    // the way back) and shows through a site page pulled down to it. Its entry in the stack draws nothing.
    Box(Modifier.fillMaxSize().padding(barPadding).consumeWindowInsets(barPadding)) {
    // Covered, the map's search, chips and list are out of TalkBack's reach: only the screen on top is there.
    Box(if (backStack.lastOrNull() != MapKey) Modifier.fillMaxSize().clearAndSetSemantics {} else Modifier.fillMaxSize()) {
    MapScreen(
      onOpenSite = { id, hour -> push(SiteKey(id, openAt = hour)) },
      onNavigateTo = { id, name, lat, lon -> push(NavigateKey(id, name, lat, lon)) },
      onAddSite = { lat, lon -> push(AddSiteKey(lat, lon)) },
      showSite = showOnMap,
      onShown = { showOnMap = null },
      peekSite = peekOnMap,
      covered = backStack.lastOrNull() != MapKey,
    )
    }
    NavDisplay(
      backStack = backStack,
      modifier = Modifier.fillMaxSize(),
      onBack = { backStack.removeLastOrNull() },
      entryDecorators =
        listOf(rememberSaveableStateHolderNavEntryDecorator(), rememberViewModelStoreNavEntryDecorator()),
      entryProvider =
        entryProvider {
          entry<MapKey> {}
          entry<AddSiteKey> { key ->
            AddSiteScreen(
              lat = key.lat,
              lon = key.lon,
              onBack = leave,
              onSignIn = { push(SignInKey) },
              // The new site's page takes the form's place, so Back goes to the map.
              onAdded = { site ->
                if (backStack.lastOrNull() == key) {
                  leave()
                  push(SiteKey(site.id))
                }
              },
            )
          }
          entry<SiteKey> { key ->
            SiteScreen(
              siteId = key.siteId,
              reportAt = key.reportAt,
              openAt = key.openAt,
              onBack = leave,
              onSignIn = { push(SignInKey) },
              onNavigate = { site -> push(NavigateKey(site.id, site.name, site.lat, site.lon)) },
              onEditTexts = { site -> push(SiteTextsKey(site.id, site.name)) },
              onTextHistory = { site -> push(SiteHistoryKey(site.id, site.name)) },
              onMovePin = { site -> push(PinMoveKey(site.id, site.name)) },
              // Pulled down: the map under the page previews the site while the pull goes on (null: let go short).
              onPeekMap = { site -> peekOnMap = site?.onMap() },
              // Wherever the page was opened from (map, list, plan, Navigate), the map is the stack's root.
              onShowOnMap = { site ->
                peekOnMap = null
                showOnMap = site.onMap()
                while (backStack.size > 1) backStack.removeLastOrNull()
              },
            )
          }
          entry<SiteHistoryKey> { key -> SiteHistoryScreen(key.siteId, key.siteName, onBack = leave) }
          entry<PinMoveKey> { key ->
            PinMoveScreen(key.siteId, key.siteName, onBack = leave, onSignIn = { push(SignInKey) })
          }
          entry<SiteTextsKey> { key ->
            SiteTextsScreen(key.siteId, key.siteName, onBack = leave, onSignIn = { push(SignInKey) })
          }
          entry<NavigatePickKey> { key ->
            NavigatePickScreen(
              onBack = leave.takeUnless { isTabRoot(key) },
              // The list makes way for the trip, so Back from navigating goes to the map.
              onPick = { site ->
                if (backStack.lastOrNull() == key) {
                  leave()
                  push(NavigateKey(site.id, site.name, site.lat, site.lon))
                }
              },
            )
          }
          entry<NavigateKey> { key -> NavigateScreen(key.destinationId, key.name, key.lat, key.lon, onBack = leave) }
          entry<SignInKey> { key ->
            val root = isTabRoot(key)
            val toScoreboard: () -> Unit = { if (backStack.getOrNull(backStack.size - 2) == ScoreboardKey) leave() else push(ScoreboardKey) }
            SignInScreen(
              onDone = { if (root) swapYou(AccountKey) else leave() },
              onBack = leave.takeUnless { root },
              onScoreboard = toScoreboard.takeIf { root },
            )
          }
          entry<AccountKey> { key ->
            val root = isTabRoot(key)
            AccountScreen(
              onBack = leave.takeUnless { root },
              onSignedOut = { if (backStack.lastOrNull() == key) { if (root) swapYou(SignInKey) else leave() } },
              onPlans = { push(PlansKey) },
              // From the scoreboard's own "You" button: back to it, not a second scoreboard (and account) on top.
              onScoreboard = { if (backStack.getOrNull(backStack.size - 2) == ScoreboardKey) leave() else push(ScoreboardKey) },
              onMyPage = { nickname -> push(DiverKey(nickname)) },
            )
          }
          entry<ScoreboardKey> {
            ScoreboardScreen(
              onBack = leave,
              onDiver = { nickname -> push(DiverKey(nickname)) },
              onSite = { id -> push(SiteKey(id)) },
              // Opened from the You tab: go back to it rather than stack a second account (or sign-in) on top, which
              // the tab bar would also take for the tab's own screen.
              onAccount = { signedIn ->
                val you = if (signedIn) AccountKey else SignInKey
                if (backStack.getOrNull(backStack.size - 2) == you) leave() else if (you !in backStack) push(you) else {
                  while (backStack.lastOrNull() != you) backStack.removeLastOrNull()
                }
              },
            )
          }
          entry<DiverKey> { key ->
            DiverScreen(
              key.nickname,
              onBack = leave,
              // Opened from the account screen ("My public page"): go back to it rather than stack a second one.
              onAccount = {
                if (backStack.getOrNull(backStack.size - 2) == AccountKey) leave() else push(AccountKey)
              },
              onSignIn = { push(SignInKey) },
              onSite = { id -> push(SiteKey(id)) },
            )
          }
          entry<PlansKey> { key ->
            PlansScreen(
              onBack = leave.takeUnless { isTabRoot(key) },
              onOpenPlan = { id -> push(PlanKey(id)) },
              onNewPlan = { push(PlanEditKey()) },
              onSignIn = { push(SignInKey) },
            )
          }
          entry<PlanKey> { key ->
            PlanScreen(
              planId = key.planId,
              onBack = leave,
              onOpenSite = { id -> push(SiteKey(id)) },
              onReport = { id, time -> push(SiteKey(id, reportAt = time)) },
              onEdit = { push(PlanEditKey(key.planId)) },
              onSignIn = { push(SignInKey) },
            )
          }
          entry<PlanEditKey> { key ->
            PlanEditScreen(
              planId = key.planId,
              onBack = leave,
              // A new plan opens its page in the editor's place; a changed one goes back to its page, which reloads.
              onSaved = { id ->
                if (backStack.lastOrNull() == key) {
                  leave()
                  if (key.planId == null) push(PlanKey(id))
                }
              },
              // The deleted plan's page goes too.
              onDeleted = {
                if (backStack.lastOrNull() == key) {
                  leave()
                  if (backStack.lastOrNull() == key.planId?.let(::PlanKey)) leave()
                }
              },
              onSignIn = { push(SignInKey) },
            )
          }
        },
    )
    }
  }
}

/** Which tab's top screen is showing, or null on any screen deeper than that (the bar hides there). */
internal fun tabOf(stack: List<NavKey>): Tab? =
  when {
    stack.size == 1 && stack[0] == MapKey -> Tab.Now
    stack.size == 2 && stack[0] == MapKey -> Tab.entries.firstOrNull { stack[1] in tabRoots(it) }
    else -> null
  }

/**
 * The one table of each tab's top screen, kept on the map: none for Now (the map itself); You has two, the account
 * when signed in and sign-in when not.
 */
internal fun tabRoots(tab: Tab): List<NavKey> =
  when (tab) {
    Tab.Now -> emptyList()
    Tab.Plans -> listOf(PlansKey)
    Tab.Navigate -> listOf(NavigatePickKey)
    Tab.You -> listOf(AccountKey, SignInKey)
  }

/** The screen a tab opens on: the first of its roots, or for You the second when signed out. */
internal fun rootOf(tab: Tab, signedIn: Boolean): NavKey? {
  val roots = tabRoots(tab)
  return if (tab == Tab.You && !signedIn) roots.getOrNull(1) else roots.firstOrNull()
}

private fun ApiSite.onMap() = ShowOnMap(id, lat, lon)
