package id.znetworks.nexus.feature.projects

import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** FOLDERS-DND (10 Oct): the server's folder-tree rules, mirrored; drop keys; who sees what. */
class FolderTreeTest {
    // a › b › c › d (4 levels), e at the top, x in a missing parent (shows at the top).
    private val folders = listOf(
        ProjectFolder("a", "Clients"), ProjectFolder("b", "ACME", parentFolderId = "a"),
        ProjectFolder("c", "Launch", parentFolderId = "b"), ProjectFolder("d", "Week 1", parentFolderId = "c"),
        ProjectFolder("e", "Internal"), ProjectFolder("x", "Orphan", parentFolderId = "gone"),
    )
    private val projects = listOf(Project("p1", "Event", folderId = "c"), Project("p2", "Loose"), Project("p3", "Lost", folderId = "gone"))
    private val t = FolderTree(folders, projects)

    @Test fun depthHeightAndPath() {
        assertEquals(1, t.depth("a")); assertEquals(4, t.depth("d")); assertEquals(1, t.depth("x"))
        assertEquals(4, t.height("a")); assertEquals(1, t.height("d"))
        assertEquals("Clients › ACME › Launch", t.path("c"))
        assertEquals(listOf("a", "b", "c", "d", "e", "x"), t.inOrder().map { it.id })
        assertEquals(listOf("p2", "p3"), t.loose().map { it.id })
    }

    @Test fun folderMoves() {
        assertFalse(t.canMoveFolder("a", "a")); assertFalse(t.canMoveFolder("a", "c"))   // itself / its own subfolder
        assertFalse(t.canMoveFolder("e", "d"))                                           // would be level 5
        assertTrue(t.canMoveFolder("e", "c"))                                            // level 4
        assertTrue(t.canMoveFolder("b", "e"))                                            // level 1 + b's 3 levels = 4
        assertFalse(t.canMoveFolder("a", "e"))                                           // level 1 + a's 4 levels = 5
        assertFalse(t.canMoveFolder("c", "b"))                                           // already there
        assertTrue(t.canMoveFolder("c", null)); assertFalse(t.canMoveFolder("a", null))
        assertEquals(emptyList<String>(), t.folderTargets("a").map { it.id })                // 4 levels already: fits nowhere
        assertEquals(listOf("a", "b", "c", "x"), t.folderTargets("e").map { it.id })      // not d: that would be level 5
        assertTrue(t.canHaveSubfolder("c")); assertFalse(t.canHaveSubfolder("d"))
    }

    @Test fun projectMovesAndVisibility() {
        val p1 = projects[0]
        assertFalse(t.canMoveProject(p1, "c")); assertTrue(t.canMoveProject(p1, "d")); assertTrue(t.canMoveProject(p1, null))
        assertFalse(t.canMoveProject(projects[1], null))
        assertFalse(t.projectTargets(p1).any { it.id == "c" })
        assertTrue(t.hasProjects("a")); assertFalse(t.hasProjects("e")); assertFalse(t.hasProjects("d"))
        assertEquals(2, t.count("c"))                                                   // d + p1
    }

    @Test fun dropKeys() {
        assertEquals("pin/f:a", TreeDrag.key("pin", "a"))
        assertEquals("a", TreeDrag.folderOf("pin/f:a")); assertNull(TreeDrag.folderOf(TreeDrag.ROOT))
    }

    @Test fun filteredFoldersKeepOnlyPathsToMatchingProjects() {
        val filtered = FolderTree(folders + ProjectFolder("s", "Side branch", parentFolderId = "a"), listOf(projects[0]))
        for (canManage in listOf(false, true)) {
            assertEquals(listOf("a"), filtered.visibleFolders(null, canManage, true).map { it.id })
            assertEquals(listOf("b"), filtered.visibleFolders("a", canManage, true).map { it.id })
            assertEquals(listOf("c"), filtered.visibleFolders("b", canManage, true).map { it.id })
            assertTrue(filtered.visibleFolders("c", canManage, true).isEmpty())
            assertEquals(1, filtered.matchingProjectCount("a"))
            assertFalse(filtered.showNoFolder(canManage, true))
        }
    }

    @Test fun looseMatchesAndZeroMatches() {
        val loose = FolderTree(folders, projects.drop(1))
        val empty = FolderTree(folders)
        for (canManage in listOf(false, true)) {
            assertTrue(loose.visibleFolders(null, canManage, true).isEmpty())
            assertTrue(loose.showNoFolder(canManage, true))
            assertTrue(empty.visibleFolders(null, canManage, true).isEmpty())
            assertFalse(empty.showNoFolder(canManage, true))
        }
        assertEquals(listOf("p2", "p3"), loose.loose().map { it.id })
        assertEquals(listOf("a", "e", "x"), empty.visibleFolders(null, true, false).map { it.id })
        assertTrue(empty.showNoFolder(true, false))
        assertEquals(listOf("a"), t.visibleFolders(null, false, false).map { it.id })
        assertTrue(t.visibleFolders("c", false, false).isEmpty())
        assertEquals(listOf("d"), t.visibleFolders("c", true, false).map { it.id })
    }

    @Test fun rootDropTargetWhileDraggingFilteredResults() {
        val filtered = FolderTree(folders, listOf(projects[0]))
        val drag = TreeDrag()
        val drops = mutableListOf<Pair<TreeDrag.Item, String?>>()
        drag.onDrop = { item, target -> drops.add(item to target) }
        val item = TreeDrag.ProjectItem(projects[0])
        assertFalse(drag.needsRootDropTarget(filtered, canManage = true))

        drag.start(item, Offset.Zero)
        assertTrue(drag.needsRootDropTarget(filtered, canManage = true))
        assertFalse(drag.needsRootDropTarget(filtered, canManage = false))
        assertFalse(drag.needsRootDropTarget(FolderTree(folders), canManage = true))
        assertFalse(drag.needsRootDropTarget(t, canManage = true))
        drag.cancel()
        assertFalse(drag.needsRootDropTarget(filtered, canManage = true))
        assertTrue(drops.isEmpty())

        drag.start(item, Offset.Zero)
        drag.targets[TreeDrag.key("tree", "a")] = Rect(0f, 0f, 20f, 20f)
        drag.targets[TreeDrag.ROOT] = Rect(0f, 10f, 20f, 20f)
        drag.move(Offset(10f, 15f))
        drag.end()
        assertEquals(listOf(item to null), drops)
        assertFalse(drag.needsRootDropTarget(filtered, canManage = true))

        drag.start(TreeDrag.FolderItem(folders[0]), Offset.Zero)
        assertFalse(drag.needsRootDropTarget(filtered, canManage = true))
        drag.start(TreeDrag.FolderItem(folders[1]), Offset.Zero)
        assertTrue(drag.needsRootDropTarget(filtered, canManage = true))
    }

    @Test fun menusAndRoles() {
        val tree = File("src/main/java/id/znetworks/nexus/feature/projects/ProjectTree.kt").readText()
        listOf("fm_open_view", "fm_new_project", "fm_new_sub", "fm_edit", "fm_move", "fm_pin", "fm_delete", "pm_open", "pm_move", "pm_remove", "pm_settings")
            .forEach { assertTrue(it, "R.string.$it" in tree) }
        assertTrue("if (s.canManage) DragHandle(" in tree)
        val vm = File("src/main/java/id/znetworks/nexus/feature/projects/ProjectsScreen.kt").readText()
        assertTrue("c.viewer.canAdminister" in vm)
    }
}
