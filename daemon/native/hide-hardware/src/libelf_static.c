// SPDX-License-Identifier: GPL-2.0-only
//
// Debian's libelf.a 0.192 lacks these two functions of elfutils' internal
// library. They manage a tree that only elf_getdata_rawchunk() fills, which
// libbpf never calls, so an empty tree needs nothing. If a later version did
// use the tree, linking would fail for want of eu_tsearch().
void eu_search_tree_init(void *tree);
void eu_search_tree_fini(void *tree, void (*free_node)(void *));

void eu_search_tree_init(void *tree)
{
	(void)tree;
}

void eu_search_tree_fini(void *tree, void (*free_node)(void *))
{
	(void)tree;
	(void)free_node;
}
