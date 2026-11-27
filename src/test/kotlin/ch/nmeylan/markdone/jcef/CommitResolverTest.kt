package ch.nmeylan.markdone.jcef

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class CommitResolverTest {
    @Test
    fun validHash() {
        assertTrue(CommitResolver.isValidHash("e80375a"))
        assertTrue(CommitResolver.isValidHash("E80375A"))
        assertTrue(CommitResolver.isValidHash("1234567"))
        assertTrue(CommitResolver.isValidHash("e80375a0123456789abcdefABCDEF0123456789a"))
        assertFalse(CommitResolver.isValidHash("e80375"))
        assertFalse(CommitResolver.isValidHash("e80375a0123456789abcdefABCDEF0123456789ab"))
        assertFalse(CommitResolver.isValidHash("deadbeeg"))
        assertFalse(CommitResolver.isValidHash("--all"))
        assertFalse(CommitResolver.isValidHash(""))
    }

    @Test
    fun onlyCommitsOfExactlyOneRepositoryExist() {
        val first = CommitResolver.parseBatchCheck(
            listOf(
                "e80375a commit e80375a0123456789abcdef0123456789abcdef0",
                "9d0bd5c commit 9d0bd5c0123456789abcdef0123456789abcdef0",
                "deadbeef missing",
                "011e2a4 ambiguous",
                "96a132d blob 96a132d26a9d6aaaa8e87d8cfce1e55eef75fc16",
            )
        )
        assertEquals(setOf("e80375a", "9d0bd5c"), CommitResolver.uniqueCommits(listOf(first)))

        val second = CommitResolver.parseBatchCheck(
            listOf(
                "e80375a missing",
                "9d0bd5c commit 9d0bd5cfedcba9876543210fedcba9876543210f",
                "011e2a4 commit 011e2a40123456789abcdef0123456789abcdef0",
            )
        )
        assertEquals(setOf("e80375a"), CommitResolver.uniqueCommits(listOf(first, second)))
    }
}
