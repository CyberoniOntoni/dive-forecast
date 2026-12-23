package app.fiftybar.divecurrent.ui.site

import app.fiftybar.divecurrent.data.api.ApiReview
import app.fiftybar.divecurrent.data.api.ApiReviews
import org.junit.Assert.assertEquals
import org.junit.Test

class ReviewsUiStateTest {
  private fun card(review: String?) = ApiReviews(siteId = "s", mine = ApiReview(nickname = "Manta", score = 4, review = review))

  private val signedOut = ApiReviews(siteId = "s")

  @Test
  fun aReviewNotSavedYetSurvivesReadingTheCardAgain() {
    val typed = ReviewsUiState().showing(card("Good")).copy(draft = "Good, go early")
    assertEquals("Good, go early", typed.showing(card("Good")).draft)
    // The sign-in ran out on Save, and the diver signed in again.
    assertEquals("Good, go early", typed.showing(signedOut).showing(card("Good")).draft)
  }

  @Test
  fun aReviewNotTouchedFollowsTheServer() {
    val shown = ReviewsUiState().showing(card("Good"))
    assertEquals("Good", shown.draft)
    assertEquals("Changed on the web", shown.showing(card("Changed on the web")).draft)
    assertEquals("", shown.showing(signedOut).draft)
  }
}
